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

test('R8-02: failure reports emit exact confirmed quarantinedMediaIds and separate quarantineFailures across Cases A-D', async () => {
  const backupDir = await fs.mkdtemp(path.join(os.tmpdir(), 'de-r8-02-'));
  try {
    const backupStore = createFilesystemBackupStore(backupDir);
    const bytes1 = Buffer.from('asset-one-bytes');
    const bytes2 = Buffer.from('asset-two-bytes');
    const bytes3 = Buffer.from('asset-three-bytes');

    const sha1 = crypto.createHash('sha256').update(bytes1).digest('hex');
    const sha2 = crypto.createHash('sha256').update(bytes2).digest('hex');
    const sha3 = crypto.createHash('sha256').update(bytes3).digest('hex');

    const makeSnapshot = async (items) => {
      const snap = await createCloudBackupSnapshot({
        runId: 'snap-r8-02',
        target: 'active',
        revision: {
          id: 'rev-src',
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
            team: items.map((it, i) => ({
              id: `t-${i}`,
              initials: 'A',
              name: `T${i}`,
              role: 'Lead',
              email: `t${i}@example.com`,
              mediaId: it.mediaId,
              photoUrl: '',
            })),
            testimonials: [],
            faqs: [],
            advisorKb: [],
            updatedAt: new Date().toISOString(),
          },
        },
        allMedia: items.map((it) => ({
          id: it.mediaId,
          visibility: 'PUBLIC',
          storageKey: it.storageKey,
          mimeType: 'image/png',
          status: 'READY',
          expectedSizeBytes: it.bytes.length,
          actualSizeBytes: it.bytes.length,
          width: 1,
          height: 1,
          sha256: it.sha,
          ownerType: 'team',
          ownerId: it.mediaId,
          uploadedById: 'u1',
          createdAt: new Date(),
        })),
        sourceStorage: {
          async readObjectForInspection({ storageKey }) {
            const found = items.find((it) => it.storageKey === storageKey);
            return found ? { bytes: found.bytes, sizeBytes: found.bytes.length } : null;
          },
        },
        backupStore,
      });
      assert.equal(snap.status, 'complete');
      return snap;
    };

    const item1 = { mediaId: 'src-1', storageKey: 'public/one.png', bytes: bytes1, sha: sha1 };
    const item2 = { mediaId: 'src-2', storageKey: 'public/two.png', bytes: bytes2, sha: sha2 };
    const item3 = { mediaId: 'src-3', storageKey: 'public/three.png', bytes: bytes3, sha: sha3 };
    const snap1 = await makeSnapshot([item1]);
    const snap3 = await makeSnapshot([item1, item2, item3]);

    const createHarness = (opts = {}) => {
      const mediaRows = new Map();
      const files = new Map();
      let seq = 0;
      let importCalls = 0;
      let currentDraftId = opts.initialDraftId ?? 'rev-A';

      const contentStore = {
        async getWorkingDraft() {
          return {
            pointer: { siteKey: 'default', activeRevisionId: 'rev-pub', draftRevisionId: currentDraftId },
            revision: currentDraftId ? { id: currentDraftId, revisionNumber: 1, siteKey: 'default', status: 'DRAFT' } : null,
          };
        },
        async createPendingMedia(input) {
          seq += 1;
          const id = `dest-m-${seq}`;
          const row = { id, ...input, status: 'PENDING' };
          mediaRows.set(id, row);
          return { ...row };
        },
        async updateMediaStatus({ id, status }) {
          if (opts.onUpdateMediaStatus) {
            const custom = opts.onUpdateMediaStatus({ id, status, mediaRows });
            if (custom !== undefined) return custom;
          }
          const row = mediaRows.get(id);
          if (!row) return null;
          row.status = status;
          return { ...row };
        },
        async importDraftRevision(input) {
          importCalls += 1;
          if (input.baseRevisionId !== currentDraftId) {
            return { conflict: true, currentRevisionId: currentDraftId };
          }
          currentDraftId = 'rev-restored';
          return { conflict: false, revision: { id: currentDraftId, revisionNumber: 2, siteKey: 'default', status: 'DRAFT' } };
        },
      };

      const targetStorage = {
        async writeObject({ storageKey, visibility, bytes }) {
          if (opts.failWriteForKey && storageKey.includes(opts.failWriteForKey)) {
            throw new Error('simulated_upload_boom');
          }
          files.set(`${visibility}:${storageKey}`, Buffer.from(bytes));
          return { url: `https://recovery.cdn/${storageKey}` };
        },
        async readObject({ storageKey, visibility }) {
          const b = files.get(`${visibility}:${storageKey}`);
          if (!b) return null;
          if (opts.corruptReadForKey && storageKey.includes(opts.corruptReadForKey)) {
            const bad = Buffer.from('corrupted-bytes');
            return { bytes: bad, sizeBytes: bad.length };
          }
          return { bytes: b, sizeBytes: b.length };
        },
        async deleteObject({ storageKey, visibility }) {
          files.delete(`${visibility}:${storageKey}`);
        },
      };

      return { contentStore, targetStorage, mediaRows, getImportCalls: () => importCalls, setDraft: (id) => { currentDraftId = id; } };
    };

    // Case A: Single failed upload -> destination ID (NOT source ID) confirmed in quarantinedMediaIds, 0 draft imports
    const hA = createHarness({ failWriteForKey: 'one.png' });
    const resA = await executeRestoreWithCapturedBase({
      runId: 'r802-a',
      snapshot: snap1,
      backupStore,
      contentStore: hA.contentStore,
      targetStorage: hA.targetStorage,
      authorId: 'u-admin',
    });
    assert.equal(resA.ok, false);
    assert.equal(resA.reason, 'media_restore_failed');
    assert.equal(hA.getImportCalls(), 0);
    assert.deepEqual(resA.quarantinedMediaIds, ['dest-m-1'], 'must report confirmed destination ID, not empty list');
    assert.deepEqual(resA.quarantineFailures, []);
    assert.equal(hA.mediaRows.get('dest-m-1').status, 'QUARANTINED');
    assert.ok(resA.failures.some((f) => f.reason === 'target_upload_failed'));

    // Case B: Mixed batch (1 READY, 1 failed upload, 1 bad checksum) -> READY excluded, exact 2 confirmed IDs
    const hB = createHarness({ failWriteForKey: 'two.png', corruptReadForKey: 'three.png' });
    const resB = await executeRestoreWithCapturedBase({
      runId: 'r802-b',
      snapshot: snap3,
      backupStore,
      contentStore: hB.contentStore,
      targetStorage: hB.targetStorage,
      authorId: 'u-admin',
    });
    assert.equal(resB.ok, false);
    assert.equal(resB.reason, 'media_restore_failed');
    assert.equal(hB.mediaRows.get('dest-m-1').status, 'READY');
    assert.equal(hB.mediaRows.get('dest-m-2').status, 'QUARANTINED');
    assert.equal(hB.mediaRows.get('dest-m-3').status, 'QUARANTINED');
    assert.deepEqual([...resB.quarantinedMediaIds].sort(), ['dest-m-2', 'dest-m-3']);
    assert.equal(new Set(resB.quarantinedMediaIds).size, resB.quarantinedMediaIds.length);
    assert.deepEqual(resB.quarantineFailures, []);

    // Case C: Status update failures (null return, thrown error, mismatched status) -> zero false confirmations
    const hC = createHarness({
      onUpdateMediaStatus({ id, status, mediaRows }) {
        if (status !== 'QUARANTINED') return undefined;
        if (id === 'dest-m-1') return null;
        if (id === 'dest-m-2') throw new Error('db_write_denied');
        if (id === 'dest-m-3') return { ...mediaRows.get(id), status: 'PENDING' };
        return undefined;
      },
    });
    const origImp = hC.contentStore.importDraftRevision;
    hC.contentStore.importDraftRevision = async (inp) => {
      hC.setDraft('rev-B');
      return origImp(inp);
    };
    const resC = await executeRestoreWithCapturedBase({
      runId: 'r802-c',
      snapshot: snap3,
      backupStore,
      contentStore: hC.contentStore,
      targetStorage: hC.targetStorage,
      authorId: 'u-admin',
    });
    assert.equal(resC.ok, false);
    assert.equal(resC.reason, 'draft_conflict');
    assert.deepEqual(resC.quarantinedMediaIds, [], 'none of the failed updates may be counted as quarantined');
    assert.equal(resC.quarantineFailures.length, 3);
    assert.deepEqual(
      resC.quarantineFailures.map((f) => f.mediaId).sort(),
      ['dest-m-1', 'dest-m-2', 'dest-m-3']
    );

    // Case D: Mixed update failure (1 fails, 2 succeed) -> successful quarantines are NOT hidden
    const hD = createHarness({
      onUpdateMediaStatus({ id, status }) {
        if (status === 'QUARANTINED' && id === 'dest-m-2') return null;
        return undefined;
      },
    });
    const origImpD = hD.contentStore.importDraftRevision;
    hD.contentStore.importDraftRevision = async (inp) => {
      hD.setDraft('rev-B');
      return origImpD(inp);
    };
    const resD = await executeRestoreWithCapturedBase({
      runId: 'r802-d',
      snapshot: snap3,
      backupStore,
      contentStore: hD.contentStore,
      targetStorage: hD.targetStorage,
      authorId: 'u-admin',
    });
    assert.equal(resD.ok, false);
    assert.equal(resD.reason, 'draft_conflict');
    assert.deepEqual([...resD.quarantinedMediaIds].sort(), ['dest-m-1', 'dest-m-3']);
    assert.deepEqual(resD.quarantineFailures.map((f) => f.mediaId), ['dest-m-2']);
  } finally {
    await fs.rm(backupDir, { recursive: true, force: true });
  }
});
