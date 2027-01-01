import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  createCloudBackupSnapshot,
  createFilesystemBackupStore,
} from '../dist/modules/content/cloudBackup.js';
import { validateRecoveryTargetConfig } from '../dist/modules/content/recoveryGuard.js';
import { executeRestoreWithCapturedBase } from '../dist/modules/content/restoreRunner.js';

const APPROVED_B = {
  dbHost: 'aws-1-ap-south-1.pooler.supabase.com',
  dbName: 'postgres',
  dbTenantRef: 'recrefB222',
  supabaseRef: 'recrefB222',
  publicBucket: 'rec-public',
  privateBucket: 'rec-private',
};

const BASE = {
  targetDatabaseUrl: 'postgresql://postgres.recrefB222:TargetSecret@aws-1-ap-south-1.pooler.supabase.com:5432/postgres?sslmode=require',
  targetSupabaseUrl: 'https://recrefB222.supabase.co',
  targetServiceRoleKey: 'sb_secret_target_only',
  targetPublicBucket: 'rec-public',
  targetPrivateBucket: 'rec-private',
  sourceDatabaseUrl: 'postgresql://postgres.srcrefA111:SourceSecret@aws-1-ap-northeast-1.pooler.supabase.com:5432/postgres?sslmode=require',
  sourceSupabaseUrl: 'https://srcrefA111.supabase.co',
  approvedProfile: APPROVED_B,
  allowInPlace: false,
};

const DB_C = 'postgresql://postgres.otherC333:OtherSecret@aws-1-ap-south-1.pooler.supabase.com:5432/postgres?sslmode=require';
const STORAGE_C = 'https://otherC333.supabase.co';

test('R6-04: validateRecoveryTargetConfig requires ALL 5 explicit target values with zero fallback', () => {
  const fields = [
    'targetDatabaseUrl',
    'targetSupabaseUrl',
    'targetServiceRoleKey',
    'targetPublicBucket',
    'targetPrivateBucket',
  ];
  for (const field of fields) {
    const res = validateRecoveryTargetConfig({ ...BASE, [field]: '' });
    assert.equal(res.ok, false, `expected missing ${field} to fail`);
    assert.match(res.reason, /no fallback to source/i);
  }
});

test('R6-04 / R7-02: approves B+B pair, rejects B+C, C+B, swapped buckets, missing profile, source-equivalent, and unapproved pooler tenant', () => {
  // Approved B + B succeeds with redacted aliases (ZERO secret leakage!)
  const ok = validateRecoveryTargetConfig(BASE);
  assert.equal(ok.ok, true);
  assert.equal(ok.mode, 'independent');
  assert.equal(ok.targetDatabase.redactedAlias, 'db:ref=recrefB222@aws-1-ap-south-1.pooler.supabase.com:5432/postgres'.toLowerCase());
  assert.equal(ok.targetDatabase.redactedAlias.includes('TargetSecret'), false);
  assert.equal(ok.targetStorage.redactedAlias.includes('TargetSecret'), false);
  assert.equal(ok.targetDatabase.redactedAlias.includes('SourceSecret'), false);

  // R7-02: Unapproved pair B (DB) + C (Storage) -> rejected!
  const bc = validateRecoveryTargetConfig({ ...BASE, targetSupabaseUrl: STORAGE_C });
  assert.equal(bc.ok, false);
  assert.match(bc.reason, /Unapproved recovery storage project/i);

  // R7-02: Unapproved pair C (DB) + B (Storage) -> rejected!
  const cb = validateRecoveryTargetConfig({ ...BASE, targetDatabaseUrl: DB_C });
  assert.equal(cb.ok, false);
  assert.match(cb.reason, /Unapproved recovery database tenant/i);

  // R7-02: Swapped buckets -> rejected!
  const swapped = validateRecoveryTargetConfig({
    ...BASE,
    targetPublicBucket: 'rec-private',
    targetPrivateBucket: 'rec-public',
  });
  assert.equal(swapped.ok, false);
  assert.match(swapped.reason, /bucket names/i);

  // R7-02: Missing or partial approved profile -> rejected!
  assert.equal(validateRecoveryTargetConfig({ ...BASE, approvedProfile: null }).ok, false);
  assert.equal(validateRecoveryTargetConfig({ ...BASE, approvedProfile: { ...APPROVED_B, dbHost: '' } }).ok, false);
  assert.equal(validateRecoveryTargetConfig({ ...BASE, approvedProfile: { ...APPROVED_B, dbTenantRef: '' } }).ok, false);

  // Same DB + same storage without --allow-in-place -> rejected
  const sameBoth = validateRecoveryTargetConfig({
    ...BASE,
    targetDatabaseUrl: BASE.sourceDatabaseUrl,
    targetSupabaseUrl: BASE.sourceSupabaseUrl,
  });
  assert.equal(sameBoth.ok, false);
  assert.match(sameBoth.reason, /--allow-in-place/);
  assert.equal(sameBoth.reason.includes('SourceSecret'), false);

  // Mixed source DB + new storage / new DB + source storage -> rejected
  assert.equal(validateRecoveryTargetConfig({ ...BASE, targetDatabaseUrl: BASE.sourceDatabaseUrl }).ok, false);
  assert.equal(validateRecoveryTargetConfig({ ...BASE, targetSupabaseUrl: BASE.sourceSupabaseUrl }).ok, false);

  // Identical public & private buckets -> rejected
  assert.equal(validateRecoveryTargetConfig({ ...BASE, targetPrivateBucket: BASE.targetPublicBucket }).ok, false);

  // Intentional --allow-in-place succeeds ONLY when matching source identity
  const inPlaceOk = validateRecoveryTargetConfig({
    ...BASE,
    targetDatabaseUrl: BASE.sourceDatabaseUrl,
    targetSupabaseUrl: BASE.sourceSupabaseUrl,
    allowInPlace: true,
  });
  assert.equal(inPlaceOk.ok, true);
  assert.equal(inPlaceOk.mode, 'in_place');

  const inPlaceMismatch = validateRecoveryTargetConfig({
    ...BASE,
    allowInPlace: true,
  });
  assert.equal(inPlaceMismatch.ok, false);
  assert.match(inPlaceMismatch.reason, /match the source identity/i);
});

test('R7-03: captures starting draft base (including null) BEFORE upload and rejects concurrent editor edits cleanly', async () => {
  const backupDir = await fs.mkdtemp(path.join(os.tmpdir(), 'de-r7-03-'));
  const TINY_PNG = Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
    'hex'
  );
  const sha = crypto.createHash('sha256').update(TINY_PNG).digest('hex');

  try {
    const backupStore = createFilesystemBackupStore(backupDir);
    const snapshot = await createCloudBackupSnapshot({
      runId: 'snap-r7-03',
      revision: {
        id: 'rev-src-1',
        siteKey: 'default',
        revisionNumber: 1,
        status: 'PUBLISHED',
        baseRevisionId: null,
        changeSummary: 'Source',
        authorId: 'u1',
        approverId: 'u1',
        createdAt: new Date(),
        publishedAt: new Date(),
        content: {
          services: [],
          projects: [],
          pipeline: [],
          team: [{ id: 't1', initials: 'A', name: 'Asha', role: 'Lead', email: 'a@example.com', mediaId: 'm1', photoUrl: '' }],
          testimonials: [],
          faqs: [],
          advisorKb: [],
          updatedAt: new Date().toISOString(),
        },
      },
      allMedia: [
        {
          id: 'm1',
          visibility: 'PUBLIC',
          storageKey: 'public/t1.png',
          mimeType: 'image/png',
          status: 'READY',
          expectedSizeBytes: TINY_PNG.length,
          actualSizeBytes: TINY_PNG.length,
          width: 1,
          height: 1,
          sha256: sha,
          ownerType: 'team',
          ownerId: 't1',
          uploadedById: 'u1',
          createdAt: new Date(),
        },
      ],
      sourceStorage: {
        async readObjectForInspection() {
          return { bytes: TINY_PNG, sizeBytes: TINY_PNG.length };
        },
      },
      backupStore,
    });
    assert.equal(snapshot.status, 'complete');

    const runCase = async (initialDraftId, concurrentDraftId) => {
      let currentDraftId = initialDraftId;
      let activePubId = 'rev-pub-keep';
      let importCalls = 0;
      let draftReadCalls = 0;
      const mediaRows = new Map();
      const files = new Map();
      let seq = 0;

      let releaseUpload;
      const uploadGate = concurrentDraftId
        ? new Promise((resolve) => { releaseUpload = resolve; })
        : Promise.resolve();
      let notifyStarted;
      const uploadStarted = new Promise((resolve) => { notifyStarted = resolve; });

      const contentStore = {
        async getWorkingDraft() {
          draftReadCalls += 1;
          return {
            pointer: { siteKey: 'default', activeRevisionId: activePubId, draftRevisionId: currentDraftId },
            revision: currentDraftId
              ? { id: currentDraftId, revisionNumber: 2, siteKey: 'default', status: 'DRAFT' }
              : null,
          };
        },
        async createPendingMedia(input) {
          seq += 1;
          const id = `new-m-${seq}`;
          mediaRows.set(id, { id, ...input, status: 'PENDING' });
          return { id, ...input, status: 'PENDING' };
        },
        async updateMediaStatus({ id, status }) {
          const row = mediaRows.get(id);
          if (row) row.status = status;
          return row ?? null;
        },
        async importDraftRevision(input) {
          importCalls += 1;
          if (input.baseRevisionId !== currentDraftId) {
            return { conflict: true, currentRevisionId: currentDraftId };
          }
          currentDraftId = 'rev-restored-new';
          return {
            conflict: false,
            revision: { id: currentDraftId, revisionNumber: 3, siteKey: 'default', status: 'DRAFT' },
          };
        },
      };

      const targetStorage = {
        async writeObject({ storageKey, visibility, bytes }) {
          notifyStarted();
          await uploadGate;
          files.set(`${visibility}:${storageKey}`, Buffer.from(bytes));
          return { url: `https://recovery.cdn/${storageKey}` };
        },
        async readObject({ storageKey, visibility }) {
          const b = files.get(`${visibility}:${storageKey}`);
          return b ? { bytes: b, sizeBytes: b.length } : null;
        },
        async deleteObject({ storageKey, visibility }) {
          files.delete(`${visibility}:${storageKey}`);
        },
      };

      const promise = executeRestoreWithCapturedBase({
        runId: `r703-${initialDraftId ?? 'empty'}`,
        snapshot,
        backupStore,
        contentStore,
        targetStorage,
        authorId: 'u-admin',
      });

      if (concurrentDraftId) {
        await uploadStarted;
        // Second editor saves Draft B while restore upload is paused!
        currentDraftId = concurrentDraftId;
        releaseUpload();
      }

      const result = await promise;
      return { result, currentDraftId, activePubId, importCalls, draftReadCalls, mediaRows };
    };

    // 1. Draft A -> concurrent Draft B saved mid-upload -> conflict, B & pub preserved, media quarantined, NO retry!
    const ab = await runCase('rev-A', 'rev-B');
    assert.equal(ab.result.ok, false);
    assert.equal(ab.result.reason, 'draft_conflict');
    assert.equal(ab.result.startingDraftRevisionId, 'rev-A');
    assert.equal(ab.result.currentRevisionId, 'rev-B');
    assert.equal(ab.currentDraftId, 'rev-B');
    assert.equal(ab.activePubId, 'rev-pub-keep');
    assert.equal(ab.draftReadCalls, 1, 'must NOT re-read working draft after upload');
    assert.equal(ab.importCalls, 1, 'must NOT auto-retry against newer draft');
    assert.equal(ab.result.quarantinedMediaIds.length, 1);
    assert.equal([...ab.mediaRows.values()][0].status, 'QUARANTINED');

    // 2. Empty site (null starting draft) -> editor saves first draft mid-upload -> conflict!
    const empty = await runCase(null, 'rev-first');
    assert.equal(empty.result.ok, false);
    assert.equal(empty.result.reason, 'draft_conflict');
    assert.equal(empty.result.startingDraftRevisionId, null);
    assert.equal(empty.result.currentRevisionId, 'rev-first');
    assert.equal(empty.currentDraftId, 'rev-first');
    assert.equal(empty.draftReadCalls, 1);
    assert.equal(empty.importCalls, 1);

    // 3. Clean restore without concurrent edit -> succeeds, 1 new DRAFT, published pointer untouched!
    const clean = await runCase('rev-A', null);
    assert.equal(clean.result.ok, true);
    assert.equal(clean.result.startingDraftRevisionId, 'rev-A');
    assert.equal(clean.result.createdDraftRevisionId, 'rev-restored-new');
    assert.equal(clean.result.publishedPointerUntouched, true);
    assert.equal(clean.activePubId, 'rev-pub-keep');
    assert.equal([...clean.mediaRows.values()][0].status, 'READY');
  } finally {
    await fs.rm(backupDir, { recursive: true, force: true });
  }
});
