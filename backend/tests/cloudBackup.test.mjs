import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  acquireBackupLock,
  createCloudBackupSnapshot,
  createFilesystemBackupStore,
  createSupabaseTargetStorageAdapter,
  reclaimUnusedBackupObjects,
  releaseBackupLock,
  renewBackupLock,
  restoreCloudBackupWithoutSource,
  runPersistentBackupCycle,
  verifyBackupLockOwnership,
} from '../dist/modules/content/cloudBackup.js';

const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex'
);
const TINY_PNG_SHA = crypto.createHash('sha256').update(TINY_PNG).digest('hex');

const SHARED_WEBP = Buffer.from('524946461a000000574542505650384c0d0000002f00000010071011118888fe0700', 'hex');
const SHARED_WEBP_SHA = crypto.createHash('sha256').update(SHARED_WEBP).digest('hex');

function makeRevision() {
  return {
    id: 'rev-7',
    siteKey: 'default',
    revisionNumber: 7,
    status: 'DRAFT',
    baseRevisionId: 'rev-6',
    changeSummary: 'Cloud recovery fixture',
    authorId: 'ed-1',
    approverId: null,
    createdAt: new Date('2027-01-01T00:00:00.000Z'),
    publishedAt: null,
    content: {
      services: [],
      projects: [
        { id: 'proj-1', number: '01', title: 'Shared Proj', url: 'https://example.com', mediaId: 'med-shared', imageUrl: 'https://source.bucket/shared.webp' },
      ],
      pipeline: [],
      team: [
        { id: 'team-1', initials: 'A', name: 'Asha', role: 'Lead', email: 'asha@example.com', mediaId: 'med-cloud-only', photoUrl: 'https://source.bucket/cloud.png' },
        { id: 'team-2', initials: 'B', name: 'Bala', role: 'Eng', email: 'bala@example.com', mediaId: 'med-shared', photoUrl: 'https://source.bucket/shared.webp' },
      ],
      testimonials: [],
      faqs: [],
      advisorKb: [],
      updatedAt: '2027-01-01T00:00:00.000Z',
    },
  };
}

function makeMedia() {
  return [
    {
      id: 'med-cloud-only',
      visibility: 'PUBLIC',
      storageKey: 'public/team/cloud.png',
      mimeType: 'image/png',
      status: 'READY',
      expectedSizeBytes: TINY_PNG.length,
      actualSizeBytes: TINY_PNG.length,
      width: 1,
      height: 1,
      sha256: TINY_PNG_SHA,
      ownerType: 'team',
      ownerId: 'team-1',
      uploadedById: 'ed-1',
      createdAt: new Date(),
    },
    {
      id: 'med-shared',
      visibility: 'PRIVATE',
      storageKey: 'private/shared/asset.webp',
      mimeType: 'image/webp',
      status: 'READY',
      expectedSizeBytes: SHARED_WEBP.length,
      actualSizeBytes: SHARED_WEBP.length,
      width: 1,
      height: 1,
      sha256: SHARED_WEBP_SHA,
      ownerType: 'projects',
      ownerId: 'proj-1',
      uploadedById: 'ed-1',
      createdAt: new Date(),
    },
  ];
}

test('R3-05 / T05 (4A–4D): snapshot copies bytes to independent store, restores WITHOUT source, preserves shared refs & visibility', async () => {
  const backupDir = await fs.mkdtemp(path.join(os.tmpdir(), 'de-backup-drill-'));
  try {
    const sourceObjects = new Map([
      ['public/team/cloud.png', TINY_PNG],
      ['private/shared/asset.webp', SHARED_WEBP],
    ]);
    const sourceStorage = {
      async readObjectForInspection({ storageKey }) {
        const buf = sourceObjects.get(storageKey);
        return buf ? { bytes: buf, sizeBytes: buf.length } : null;
      },
    };
    const backupStore = createFilesystemBackupStore(backupDir);

    // 4A–4B: Create verified independent backup snapshot
    const snapshot = await createCloudBackupSnapshot({
      runId: 'run-t05-001',
      revision: makeRevision(),
      allMedia: makeMedia(),
      sourceStorage,
      backupStore,
    });

    assert.equal(snapshot.status, 'complete');
    assert.equal(snapshot.retirePreviousBackup, true);
    assert.equal(snapshot.counts.uniqueAssetsCopied, 2); // shared asset copied ONCE!
    assert.equal(snapshot.counts.totalReferences, 3); // cloud-only + 2 shared refs
    assert.equal(snapshot.failures.length, 0);

    // Simulate total loss of source bucket — empty map and NO sourceStorage passed to restore!
    sourceObjects.clear();

    const targetObjects = new Map();
    let seq = 0;
    const restored = await restoreCloudBackupWithoutSource({
      snapshot,
      backupStore,
      targetStorage: {
        async writeObject({ storageKey, visibility, bytes }) {
          targetObjects.set(`${visibility}:${storageKey}`, bytes);
          return {
            url: visibility === 'PUBLIC'
              ? `https://recovery.cdn/${storageKey}`
              : `https://recovery.private/${storageKey}`,
          };
        },
      },
      createMediaRecord: async (asset) => {
        seq += 1;
        return {
          mediaId: `med-restored-${seq}`,
          storageKey: `restored/${asset.visibility.toLowerCase()}/${seq}-${path.basename(asset.storageKey)}`,
          visibility: asset.visibility,
        };
      },
    });

    assert.equal(restored.ok, true);
    assert.equal(restored.status, 'complete');
    assert.equal(restored.uniqueAssetsRestored, 2);
    assert.equal(restored.referencesRewritten, 3);
    assert.equal(restored.failures.length, 0);

    // Cloud-only image restored with PUBLIC visibility + matching SHA-256
    const team1 = restored.content.team[0];
    assert.ok(team1.mediaId && team1.mediaId !== 'med-cloud-only');
    assert.match(team1.photoUrl, /^https:\/\/recovery\.cdn\//);

    // Shared asset referenced TWICE preserves BOTH references & PRIVATE visibility!
    const team2 = restored.content.team[1];
    const proj1 = restored.content.projects[0];
    assert.equal(team2.mediaId, proj1.mediaId);
    assert.match(proj1.imageUrl, /^https:\/\/recovery\.private\//);
    assert.equal(targetObjects.size, 2);

    // Verify exact restored bytes checksums
    for (const [key, buf] of targetObjects.entries()) {
      const actualSha = crypto.createHash('sha256').update(buf).digest('hex');
      if (key.startsWith('PUBLIC:')) assert.equal(actualSha, TINY_PNG_SHA);
      if (key.startsWith('PRIVATE:')) assert.equal(actualSha, SHARED_WEBP_SHA);
    }

    // 4C / T05 negative: delete 1 copied file from backup store -> MUST prevent successful recovery report!
    await fs.unlink(path.join(backupDir, snapshot.copiedObjects[0].backupKey));
    const failedTarget = new Map();
    const incompleteRestore = await restoreCloudBackupWithoutSource({
      snapshot,
      backupStore,
      targetStorage: {
        async writeObject({ storageKey, visibility, bytes }) {
          failedTarget.set(`${visibility}:${storageKey}`, bytes);
          return { url: `https://recovery.cdn/${storageKey}` };
        },
      },
      createMediaRecord: async (asset) => ({
        mediaId: `never-${asset.mediaId}`,
        storageKey: asset.storageKey,
        visibility: asset.visibility,
      }),
    });
    assert.equal(incompleteRestore.ok, false);
    assert.equal(incompleteRestore.status, 'incomplete');
    assert.equal(failedTarget.size, 0, 'must NOT write partial target objects when backup verification fails');
  } finally {
    await fs.rm(backupDir, { recursive: true, force: true });
  }
});

test('R3-05 (4C): missing source object marks backup run incomplete and preserves previous verified backup', async () => {
  const backupDir = await fs.mkdtemp(path.join(os.tmpdir(), 'de-backup-missing-'));
  try {
    const snapshot = await createCloudBackupSnapshot({
      runId: 'run-t05-incomplete',
      revision: makeRevision(),
      allMedia: makeMedia(),
      sourceStorage: {
        async readObjectForInspection({ storageKey }) {
          return storageKey === 'public/team/cloud.png'
            ? { bytes: TINY_PNG, sizeBytes: TINY_PNG.length }
            : null; // shared asset missing!
        },
      },
      backupStore: createFilesystemBackupStore(backupDir),
    });

    assert.equal(snapshot.status, 'incomplete');
    assert.equal(snapshot.retirePreviousBackup, false);
    assert.ok(snapshot.failures.some((f) => f.mediaId === 'med-shared'));
  } finally {
    await fs.rm(backupDir, { recursive: true, force: true });
  }
});

test('R4-03 / T03A: persistent backup pins active & draft separately, locks overlaps, alerts on failure, and keeps prior verified copy', async () => {
  const backupDir = await fs.mkdtemp(path.join(os.tmpdir(), 'de-r4-03-cycle-'));
  try {
    const activeRev = { ...makeRevision(), id: 'rev-pub-1', revisionNumber: 1, status: 'PUBLISHED' };
    const draftRev = { ...makeRevision(), id: 'rev-draft-2', revisionNumber: 2, status: 'DRAFT' };
    const media = makeMedia();
    const okSource = {
      async readObjectForInspection({ storageKey }) {
        if (storageKey === 'public/team/cloud.png') return { bytes: TINY_PNG, sizeBytes: TINY_PNG.length };
        if (storageKey === 'private/shared/asset.webp') return { bytes: SHARED_WEBP, sizeBytes: SHARED_WEBP.length };
        return null;
      },
    };

    // 1. Normal run pins BOTH active and draft separately and updates latest-verified.json
    const run1 = await runPersistentBackupCycle({
      storeRootDir: backupDir,
      activeRevision: activeRev,
      draftRevision: draftRev,
      allMedia: media,
      sourceStorage: okSource,
      now: new Date('2027-01-01T02:00:00.000Z'),
    });
    assert.equal(run1.status, 'complete');
    assert.equal(run1.records.length, 2);
    assert.deepEqual(run1.records.map((r) => r.role).sort(), ['active', 'draft']);
    assert.equal(run1.latestVerifiedRunIds.length, 2);

    const latestAfterOk = JSON.parse(await fs.readFile(path.join(backupDir, 'latest-verified.json'), 'utf8'));
    assert.deepEqual(latestAfterOk.runIds, run1.latestVerifiedRunIds);

    // 2. Overlapping run rejected cleanly by exclusive backup.lock
    const lockPath = path.join(backupDir, 'backup.lock');
    await fs.writeFile(lockPath, '{"cycleId":"in-progress"}', 'utf8');
    const locked = await runPersistentBackupCycle({
      storeRootDir: backupDir,
      activeRevision: activeRev,
      draftRevision: null,
      allMedia: media,
      sourceStorage: okSource,
    });
    assert.equal(locked.status, 'skipped_locked');
    await fs.unlink(lockPath);

    // 3. Failed copy -> incomplete, fires alert webhook, NEVER overwrites latest-verified.json
    const alerts = [];
    const run2 = await runPersistentBackupCycle({
      storeRootDir: backupDir,
      activeRevision: activeRev,
      draftRevision: draftRev,
      allMedia: media,
      sourceStorage: {
        async readObjectForInspection({ storageKey }) {
          return storageKey === 'public/team/cloud.png'
            ? { bytes: TINY_PNG, sizeBytes: TINY_PNG.length }
            : null; // simulate missing shared asset
        },
      },
      alertWebhookUrl: 'https://alerts.test/backup-hook',
      fetchImpl: async (url, init) => {
        alerts.push({ url: String(url), body: JSON.parse(String(init.body)) });
        return new Response('ok', { status: 200 });
      },
      now: new Date('2027-01-02T02:00:00.000Z'),
    });
    assert.equal(run2.status, 'incomplete');
    assert.equal(run2.alertSent, true);
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].body.event, 'backup.incomplete');
    assert.deepEqual(run2.latestVerifiedRunIds, run1.latestVerifiedRunIds);

    const latestAfterFail = JSON.parse(await fs.readFile(path.join(backupDir, 'latest-verified.json'), 'utf8'));
    assert.deepEqual(latestAfterFail.runIds, run1.latestVerifiedRunIds);
    // Previous verified snapshots remain readable on disk!
    for (const id of run1.latestVerifiedRunIds) {
      const stat = await fs.stat(path.join(backupDir, 'snapshots', `${id}.json`));
      assert.ok(stat.size > 0);
    }
  } finally {
    await fs.rm(backupDir, { recursive: true, force: true });
  }
});

test('R4-03 / T03B: createSupabaseTargetStorageAdapter writes with x-upsert=false and isolates public/private buckets', async () => {
  const calls = [];
  const adapter = createSupabaseTargetStorageAdapter({
    supabaseUrl: 'https://recovery-ref.supabase.co',
    serviceRoleKey: 'test-service-key',
    publicBucket: 'rec-public',
    privateBucket: 'rec-private',
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), headers: init.headers, method: init.method });
      return new Response('{}', { status: 200 });
    },
  });

  const pub = await adapter.writeObject({
    storageKey: 'restored/r1/public/a.png',
    visibility: 'PUBLIC',
    mimeType: 'image/png',
    bytes: TINY_PNG,
  });
  const priv = await adapter.writeObject({
    storageKey: 'restored/r1/private/b.webp',
    visibility: 'PRIVATE',
    mimeType: 'image/webp',
    bytes: SHARED_WEBP,
  });

  assert.match(calls[0].url, /\/storage\/v1\/object\/rec-public\/restored\/r1\/public\/a\.png$/);
  assert.equal(calls[0].headers['x-upsert'], 'false');
  assert.equal(pub.url, 'https://recovery-ref.supabase.co/storage/v1/object/public/rec-public/restored/r1/public/a.png');

  assert.match(calls[1].url, /\/storage\/v1\/object\/rec-private\/restored\/r1\/private\/b\.webp$/);
  assert.equal(priv.url, 'https://recovery-ref.supabase.co/storage/v1/object/authenticated/rec-private/restored/r1/private/b\.webp');
});

test('R5-02: abandoned backup lock recovery, ambiguous legacy alert, competing contenders, and lost-lease protection', async () => {
  const backupDir = await fs.mkdtemp(path.join(os.tmpdir(), 'de-r5-02-locks-'));
  try {
    const activeRev = { ...makeRevision(), id: 'rev-lock-1', revisionNumber: 1, status: 'PUBLISHED' };
    const media = makeMedia();
    const okSource = {
      async readObjectForInspection({ storageKey }) {
        if (storageKey === 'public/team/cloud.png') return { bytes: TINY_PNG, sizeBytes: TINY_PNG.length };
        if (storageKey === 'private/shared/asset.webp') return { bytes: SHARED_WEBP, sizeBytes: SHARED_WEBP.length };
        return null;
      },
    };
    const alerts = [];
    const fetchImpl = async (url, init) => {
      alerts.push(JSON.parse(String(init.body)));
      return new Response('ok', { status: 200 });
    };

    let currentTime = new Date('2027-01-01T02:00:00.000Z');
    const clock = () => currentTime;
    const lockPath = path.join(backupDir, 'backup.lock');

    // 1. Legacy PID-only 2020 lock -> skipped_locked + operator alert + lock NOT blindly deleted!
    await fs.writeFile(
      lockPath,
      JSON.stringify({ cycleId: 'old-2020', startedAt: '2020-01-01T00:00:00.000Z', pid: 99999999 }),
      'utf8'
    );
    const legacy = await runPersistentBackupCycle({
      storeRootDir: backupDir,
      activeRevision: activeRev,
      draftRevision: null,
      allMedia: media,
      sourceStorage: okSource,
      alertWebhookUrl: 'https://alerts.test/hook',
      fetchImpl,
      now: clock,
    });
    assert.equal(legacy.status, 'skipped_locked');
    assert.equal(legacy.skipReason, 'ambiguous_legacy_lock');
    assert.equal(legacy.alertSent, true);
    assert.equal(alerts[alerts.length - 1].event, 'backup.lock_ambiguous');
    assert.ok(await fs.stat(lockPath), 'ambiguous legacy lock must NOT be blindly deleted');

    // 2. Malformed lock JSON -> also treated as operator alert
    await fs.writeFile(lockPath, '{not-valid-json', 'utf8');
    const malformed = await runPersistentBackupCycle({
      storeRootDir: backupDir,
      activeRevision: activeRev,
      draftRevision: null,
      allMedia: media,
      sourceStorage: okSource,
      alertWebhookUrl: 'https://alerts.test/hook',
      fetchImpl,
      now: clock,
    });
    assert.equal(malformed.status, 'skipped_locked');
    assert.equal(malformed.skipReason, 'ambiguous_legacy_lock');
    await fs.unlink(lockPath);

    // 3. Healthy active lease stays exclusive, renewal extends it, repeated skips trigger alert
    const ownerA = await acquireBackupLock({ rootDir: backupDir, cycleId: 'healthy-A', purpose: 'backup', leaseMs: 60_000, now: clock });
    assert.equal(ownerA.acquired, true);
    currentTime = new Date('2027-01-01T02:00:45.000Z');
    const renewed = await renewBackupLock({ rootDir: backupDir, ownerToken: ownerA.lock.ownerToken, leaseMs: 60_000, now: clock });
    assert.equal(renewed, true);

    // At 02:01:20 (past original lease, inside renewed lease!) -> still exclusive!
    currentTime = new Date('2027-01-01T02:01:20.000Z');
    const skip1 = await runPersistentBackupCycle({
      storeRootDir: backupDir,
      activeRevision: activeRev,
      draftRevision: null,
      allMedia: media,
      sourceStorage: okSource,
      skipAlertThreshold: 2,
      alertWebhookUrl: 'https://alerts.test/hook',
      fetchImpl,
      now: clock,
    });
    assert.equal(skip1.status, 'skipped_locked');
    assert.equal(skip1.skipReason, 'active_lease');
    assert.equal(skip1.alertSent, false);

    const skip2 = await runPersistentBackupCycle({
      storeRootDir: backupDir,
      activeRevision: activeRev,
      draftRevision: null,
      allMedia: media,
      sourceStorage: okSource,
      skipAlertThreshold: 2,
      alertWebhookUrl: 'https://alerts.test/hook',
      fetchImpl,
      now: clock,
    });
    assert.equal(skip2.status, 'skipped_locked');
    assert.equal(skip2.alertSent, true);
    assert.equal(alerts[alerts.length - 1].event, 'backup.repeated_skips');

    // 4. Advance past expiry (crashed owner A) -> two contenders race; EXACTLY ONE wins!
    currentTime = new Date('2027-01-01T02:05:00.000Z');
    const [race1, race2] = await Promise.all([
      acquireBackupLock({ rootDir: backupDir, cycleId: 'race-1', purpose: 'backup', leaseMs: 60_000, now: clock }),
      acquireBackupLock({ rootDir: backupDir, cycleId: 'race-2', purpose: 'backup', leaseMs: 60_000, now: clock }),
    ]);
    const winners = [race1, race2].filter((r) => r.acquired);
    const losers = [race1, race2].filter((r) => !r.acquired);
    assert.equal(winners.length, 1, 'exactly one contender may take over expired lock');
    assert.equal(losers.length, 1);
    assert.equal(winners[0].recoveredFromOwnerToken, ownerA.lock.ownerToken);

    // Resumed old owner A CANNOT release the new winner's lock!
    const oldReleased = await releaseBackupLock({ rootDir: backupDir, ownerToken: ownerA.lock.ownerToken, now: clock });
    assert.equal(oldReleased, false);
    const stillThere = JSON.parse(await fs.readFile(lockPath, 'utf8'));
    assert.equal(stillThere.ownerToken, winners[0].lock.ownerToken);
    assert.equal(await releaseBackupLock({ rootDir: backupDir, ownerToken: winners[0].lock.ownerToken, now: clock }), true);

    // 5. Run a baseline complete backup, then test lost-lease owner ABORTS publishing latest-verified.json!
    const baseline = await runPersistentBackupCycle({
      storeRootDir: backupDir,
      activeRevision: activeRev,
      draftRevision: null,
      allMedia: media,
      sourceStorage: okSource,
      now: clock,
    });
    assert.equal(baseline.status, 'complete');
    const latestBefore = JSON.parse(await fs.readFile(path.join(backupDir, 'latest-verified.json'), 'utf8'));

    let usurperToken = null;
    const lostRun = await runPersistentBackupCycle({
      storeRootDir: backupDir,
      activeRevision: { ...activeRev, id: 'rev-should-not-publish', revisionNumber: 9 },
      draftRevision: null,
      allMedia: media,
      sourceStorage: okSource,
      leaseMs: 1_000,
      alertWebhookUrl: 'https://alerts.test/hook',
      fetchImpl,
      now: clock,
      onBeforeFinalize: async () => {
        // Lease expires and another runner takes over before final manifest write!
        currentTime = new Date(currentTime.getTime() + 5_000);
        const take = await acquireBackupLock({
          rootDir: backupDir,
          cycleId: 'usurper',
          purpose: 'backup',
          leaseMs: 60_000,
          now: clock,
        });
        assert.equal(take.acquired, true);
        usurperToken = take.lock.ownerToken;
      },
    });
    assert.equal(lostRun.status, 'lease_lost');
    assert.equal(lostRun.alertSent, true);
    assert.equal(alerts[alerts.length - 1].event, 'backup.lease_lost');
    const latestAfter = JSON.parse(await fs.readFile(path.join(backupDir, 'latest-verified.json'), 'utf8'));
    assert.deepEqual(latestAfter.runIds, latestBefore.runIds, 'lost-lease owner MUST NOT update latest-verified.json');
    // Usurper lock MUST still be intact!
    const lockAfterLost = JSON.parse(await fs.readFile(lockPath, 'utf8'));
    assert.equal(lockAfterLost.ownerToken, usurperToken);
    await releaseBackupLock({ rootDir: backupDir, ownerToken: usurperToken, now: clock });
  } finally {
    await fs.rm(backupDir, { recursive: true, force: true });
  }
});

test('R5-03: restore creates PENDING, verifies read-back size+SHA-256 before READY, and cleans up on every failure mode', async () => {
  const backupDir = await fs.mkdtemp(path.join(os.tmpdir(), 'de-r5-03-media-'));
  try {
    const backupStore = createFilesystemBackupStore(backupDir);
    const snapshot = await createCloudBackupSnapshot({
      runId: 'run-r5-03',
      revision: makeRevision(),
      allMedia: makeMedia(),
      sourceStorage: {
        async readObjectForInspection({ storageKey }) {
          if (storageKey === 'public/team/cloud.png') return { bytes: TINY_PNG, sizeBytes: TINY_PNG.length };
          if (storageKey === 'private/shared/asset.webp') return { bytes: SHARED_WEBP, sizeBytes: SHARED_WEBP.length };
          return null;
        },
      },
      backupStore,
    });
    assert.equal(snapshot.status, 'complete');

    const runScenario = async (mode) => {
      const dbRecords = new Map();
      const targetFiles = new Map();
      const deletedKeys = [];
      let seq = 0;

      const report = await restoreCloudBackupWithoutSource({
        snapshot,
        backupStore,
        targetStorage: {
          async writeObject({ storageKey, visibility, bytes }) {
            if (mode === 'upload_fail') throw new Error('network write error');
            targetFiles.set(`${visibility}:${storageKey}`, Buffer.from(bytes));
            return { url: `https://recovery.cdn/${visibility.toLowerCase()}/${storageKey}` };
          },
          async readObject({ storageKey, visibility }) {
            const buf = targetFiles.get(`${visibility}:${storageKey}`);
            if (!buf) return null;
            if (mode === 'truncated_read') {
              const short = buf.subarray(0, buf.length - 4);
              return { bytes: short, sizeBytes: short.length };
            }
            if (mode === 'checksum_mismatch') {
              const corrupt = Buffer.from(buf);
              corrupt[0] ^= 0xff;
              return { bytes: corrupt, sizeBytes: corrupt.length };
            }
            return { bytes: buf, sizeBytes: buf.length };
          },
          async deleteObject({ storageKey, visibility }) {
            deletedKeys.push(`${visibility}:${storageKey}`);
            targetFiles.delete(`${visibility}:${storageKey}`);
          },
        },
        createMediaRecord: async (asset) => {
          seq += 1;
          const id = `pending-${mode}-${seq}`;
          const storageKey = `restored/${mode}/${seq}-${path.basename(asset.storageKey)}`;
          dbRecords.set(id, { status: 'PENDING', storageKey, visibility: asset.visibility });
          return { mediaId: id, storageKey, visibility: asset.visibility };
        },
        markMediaReady: async ({ mediaId }) => {
          if (mode === 'db_fail_after_upload') throw new Error('db connection lost');
          const rec = dbRecords.get(mediaId);
          // Verify object ALREADY exists on disk when READY is set!
          assert.ok(targetFiles.has(`${rec.visibility}:${rec.storageKey}`), 'bytes must exist before READY');
          rec.status = 'READY';
        },
        markMediaFailed: async ({ mediaId }) => {
          const rec = dbRecords.get(mediaId);
          if (rec) rec.status = 'QUARANTINED';
        },
      });

      const readyCount = [...dbRecords.values()].filter((r) => r.status === 'READY').length;
      return { report, readyCount, targetFiles, deletedKeys, dbRecords };
    };

    // 1. Failed upload -> 0 READY, content null, QUARANTINED
    const upFail = await runScenario('upload_fail');
    assert.equal(upFail.report.ok, false);
    assert.equal(upFail.report.content, null);
    assert.equal(upFail.readyCount, 0);
    assert.ok(upFail.report.failures.every((f) => f.reason === 'target_upload_failed'));

    // 2. Truncated read -> 0 READY, staged files deleted, content null
    const trunc = await runScenario('truncated_read');
    assert.equal(trunc.report.ok, false);
    assert.equal(trunc.report.content, null);
    assert.equal(trunc.readyCount, 0);
    assert.equal(trunc.targetFiles.size, 0);
    assert.equal(trunc.deletedKeys.length, 2);

    // 3. Checksum mismatch -> 0 READY, staged files deleted, content null
    const badSha = await runScenario('checksum_mismatch');
    assert.equal(badSha.report.ok, false);
    assert.equal(badSha.report.content, null);
    assert.equal(badSha.readyCount, 0);
    assert.equal(badSha.targetFiles.size, 0);

    // 4. DB failure after upload -> 0 READY, staged files deleted, content null
    const dbFail = await runScenario('db_fail_after_upload');
    assert.equal(dbFail.report.ok, false);
    assert.equal(dbFail.report.content, null);
    assert.equal(dbFail.readyCount, 0);
    assert.equal(dbFail.targetFiles.size, 0);

    // 5. Clean retry succeeds with exact 1 READY row per unique object
    const clean = await runScenario('ok');
    assert.equal(clean.report.ok, true);
    assert.equal(clean.report.uniqueAssetsRestored, 2);
    assert.equal(clean.readyCount, 2);
    assert.equal(clean.targetFiles.size, 2);
    assert.equal(clean.report.referencesRewritten, 3);
  } finally {
    await fs.rm(backupDir, { recursive: true, force: true });
  }
});

test('R5-04: orphan reclamation preserves shared & retained files, respects grace period, aborts on corrupt manifest, and skips while locked', async () => {
  const backupDir = await fs.mkdtemp(path.join(os.tmpdir(), 'de-r5-04-gc-'));
  try {
    const backupStore = createFilesystemBackupStore(backupDir);
    const UNIQ_A = Buffer.from('unique-image-A-bytes-1234567890');
    const UNIQ_B = Buffer.from('unique-image-B-bytes-0987654321');
    const mediaAll = [
      {
        id: 'med-shared',
        visibility: 'PRIVATE',
        status: 'READY',
        storageKey: 'private/shared.webp',
        mimeType: 'image/webp',
        expectedSizeBytes: SHARED_WEBP.length,
        actualSizeBytes: SHARED_WEBP.length,
        sha256: SHARED_WEBP_SHA,
      },
      {
        id: 'med-a',
        visibility: 'PUBLIC',
        status: 'READY',
        storageKey: 'public/uniq-a.png',
        mimeType: 'image/png',
        expectedSizeBytes: UNIQ_A.length,
        actualSizeBytes: UNIQ_A.length,
        sha256: crypto.createHash('sha256').update(UNIQ_A).digest('hex'),
      },
      {
        id: 'med-b',
        visibility: 'PUBLIC',
        status: 'READY',
        storageKey: 'public/uniq-b.png',
        mimeType: 'image/png',
        expectedSizeBytes: UNIQ_B.length,
        actualSizeBytes: UNIQ_B.length,
        sha256: crypto.createHash('sha256').update(UNIQ_B).digest('hex'),
      },
    ];
    const sourceStorage = {
      async readObjectForInspection({ storageKey }) {
        if (storageKey === 'private/shared.webp') return { bytes: SHARED_WEBP, sizeBytes: SHARED_WEBP.length };
        if (storageKey === 'public/uniq-a.png') return { bytes: UNIQ_A, sizeBytes: UNIQ_A.length };
        if (storageKey === 'public/uniq-b.png') return { bytes: UNIQ_B, sizeBytes: UNIQ_B.length };
        return null;
      },
    };

    const revA = {
      ...makeRevision(),
      id: 'rev-A',
      revisionNumber: 1,
      content: {
        ...makeRevision().content,
        team: [{ id: 't1', name: 'A', mediaId: 'med-a', photoUrl: '' }],
        projects: [{ id: 'p1', title: 'S', mediaId: 'med-shared', imageUrl: '' }],
      },
    };
    const revB = {
      ...makeRevision(),
      id: 'rev-B',
      revisionNumber: 2,
      content: {
        ...makeRevision().content,
        team: [{ id: 't1', name: 'B', mediaId: 'med-b', photoUrl: '' }],
        projects: [{ id: 'p1', title: 'S', mediaId: 'med-shared', imageUrl: '' }],
      },
    };

    const snapA = await createCloudBackupSnapshot({ runId: 'snap-A', revision: revA, allMedia: mediaAll, sourceStorage, backupStore });
    const snapB = await createCloudBackupSnapshot({ runId: 'snap-B', revision: revB, allMedia: mediaAll, sourceStorage, backupStore });
    assert.equal(snapA.status, 'complete');
    assert.equal(snapB.status, 'complete');

    // Expire snapshot A (remove its manifest JSON) and keep valid latest-verified.json pointing to snap-B.
    await fs.unlink(path.join(backupDir, 'snapshots', 'snap-A.json'));
    await fs.writeFile(
      path.join(backupDir, 'latest-verified.json'),
      JSON.stringify({ updatedAt: '2027-01-01T00:00:00.000Z', cycleId: 'c-b', runIds: ['snap-B'] }, null, 2),
      'utf8'
    );

    const day0 = new Date('2027-01-01T00:00:00.000Z');
    const graceMs = 7 * 24 * 60 * 60 * 1000;

    const uniqAKey = snapA.copiedObjects.find((o) => o.mediaId === 'med-a').backupKey;
    const sharedKey = snapA.copiedObjects.find((o) => o.mediaId === 'med-shared').backupKey;
    assert.ok(uniqAKey);
    assert.ok(sharedKey);

    // 1. Default dryRun observes ONLY snap-A's unique object; still in grace period -> 0 deleted!
    const dry0 = await reclaimUnusedBackupObjects({ storeRootDir: backupDir, gracePeriodMs: graceMs, now: day0 });
    assert.equal(dry0.status, 'complete');
    assert.equal(dry0.dryRun, true);
    assert.equal(dry0.candidateCount, 1);
    assert.equal(dry0.eligibleCount, 0);
    assert.equal(dry0.deletedKeys.length, 0);
    assert.equal(dry0.candidates[0].backupKey, uniqAKey);

    // 2. Concurrent backup lock -> skipped_locked with 0 deletions
    const activeLock = await acquireBackupLock({ rootDir: backupDir, cycleId: 'concurrent', purpose: 'backup', leaseMs: 60_000, now: () => day0 });
    assert.equal(activeLock.acquired, true);
    const lockedGc = await reclaimUnusedBackupObjects({ storeRootDir: backupDir, dryRun: false, gracePeriodMs: 0, now: day0 });
    assert.equal(lockedGc.status, 'skipped_locked');
    assert.equal(lockedGc.deletedKeys.length, 0);
    await releaseBackupLock({ rootDir: backupDir, ownerToken: activeLock.lock.ownerToken, now: () => day0 });

    // 3. Corrupt manifest -> aborts with 0 deletions!
    const corruptPath = path.join(backupDir, 'snapshots', 'corrupt.json');
    await fs.writeFile(corruptPath, '{bad json', 'utf8');
    const aborted = await reclaimUnusedBackupObjects({
      storeRootDir: backupDir,
      dryRun: false,
      gracePeriodMs: graceMs,
      now: new Date(day0.getTime() + graceMs + 1000),
    });
    assert.equal(aborted.status, 'aborted');
    assert.equal(aborted.deletedKeys.length, 0);
    await fs.unlink(corruptPath);

    // 4. After grace period, apply deletes ONLY med-a's unique object; shared & med-b survive!
    const day8 = new Date(day0.getTime() + graceMs + 24 * 60 * 60 * 1000);
    const applied = await reclaimUnusedBackupObjects({ storeRootDir: backupDir, dryRun: false, gracePeriodMs: graceMs, now: day8 });
    assert.equal(applied.status, 'complete');
    assert.equal(applied.deletedKeys.length, 1);
    assert.equal(applied.deletedKeys[0], uniqAKey);

    // 5. Second cleanup finds ZERO remaining eligible objects!
    const second = await reclaimUnusedBackupObjects({ storeRootDir: backupDir, dryRun: false, gracePeriodMs: graceMs, now: day8 });
    assert.equal(second.status, 'complete');
    assert.equal(second.candidateCount, 0);
    assert.equal(second.deletedKeys.length, 0);

    // 6. Restore snapshot B after cleanup — EVERY checksum passes!
    const targetFiles = new Map();
    const restoreB = await restoreCloudBackupWithoutSource({
      snapshot: snapB,
      backupStore,
      targetStorage: {
        async writeObject({ storageKey, visibility, bytes }) {
          targetFiles.set(`${visibility}:${storageKey}`, Buffer.from(bytes));
          return { url: `https://recovery.cdn/${storageKey}` };
        },
        async readObject({ storageKey, visibility }) {
          const b = targetFiles.get(`${visibility}:${storageKey}`);
          return b ? { bytes: b, sizeBytes: b.length } : null;
        },
      },
      createMediaRecord: async (asset) => ({
        mediaId: `restored-${asset.mediaId}`,
        storageKey: `restored/${asset.mediaId}`,
        visibility: asset.visibility,
      }),
    });
    assert.equal(restoreB.ok, true);
    assert.equal(restoreB.uniqueAssetsRestored, 2);
    assert.equal(restoreB.referencesRewritten, 2);
  } finally {
    await fs.rm(backupDir, { recursive: true, force: true });
  }
});

test('R6-01: expired backup lease fails verify and renew at exact boundary and blocks publish/delete after takeover', async () => {
  const backupDir = await fs.mkdtemp(path.join(os.tmpdir(), 'de-r6-01-expiry-'));
  try {
    const t0 = Date.parse('2027-01-01T10:00:00.000Z');
    let nowMs = t0;
    const clock = () => new Date(nowMs);

    // 1. Acquire 1-second lease at T
    const ownerA = await acquireBackupLock({
      rootDir: backupDir,
      cycleId: 'owner-A',
      purpose: 'backup',
      leaseMs: 1_000,
      now: clock,
    });
    assert.equal(ownerA.acquired, true);

    // At T + 999ms: still valid
    nowMs = t0 + 999;
    assert.equal(await verifyBackupLockOwnership(backupDir, ownerA.lock.ownerToken, clock), true);
    assert.equal(
      await renewBackupLock({ rootDir: backupDir, ownerToken: ownerA.lock.ownerToken, leaseMs: 1_000, now: clock }),
      true
    );

    // Lease was renewed at T + 999ms -> new expiry is T + 1999ms.
    const renewedExpiry = t0 + 1_999;
    // At exact expiry boundary (renewedExpiry), with NO replacement owner: both MUST fail!
    nowMs = renewedExpiry;
    assert.equal(await verifyBackupLockOwnership(backupDir, ownerA.lock.ownerToken, clock), false);
    assert.equal(
      await renewBackupLock({ rootDir: backupDir, ownerToken: ownerA.lock.ownerToken, leaseMs: 1_000, now: clock }),
      false
    );

    // Well past expiry (no replacement owner): still MUST fail!
    nowMs = renewedExpiry + 5_000;
    assert.equal(await verifyBackupLockOwnership(backupDir, ownerA.lock.ownerToken, clock), false);
    assert.equal(
      await renewBackupLock({ rootDir: backupDir, ownerToken: ownerA.lock.ownerToken, leaseMs: 1_000, now: clock }),
      false
    );

    // 2. Race B and C for takeover -> EXACTLY ONE wins!
    const [b, c] = await Promise.all([
      acquireBackupLock({ rootDir: backupDir, cycleId: 'contender-B', purpose: 'backup', leaseMs: 60_000, now: clock }),
      acquireBackupLock({ rootDir: backupDir, cycleId: 'contender-C', purpose: 'backup', leaseMs: 60_000, now: clock }),
    ]);
    const winners = [b, c].filter((r) => r.acquired);
    assert.equal(winners.length, 1);

    // Resumed A cannot renew or release winner's lock!
    assert.equal(await renewBackupLock({ rootDir: backupDir, ownerToken: ownerA.lock.ownerToken, leaseMs: 60_000, now: clock }), false);
    assert.equal(await releaseBackupLock({ rootDir: backupDir, ownerToken: ownerA.lock.ownerToken, now: clock }), false);
    const lockJson = JSON.parse(await fs.readFile(path.join(backupDir, 'backup.lock'), 'utf8'));
    assert.equal(lockJson.ownerToken, winners[0].lock.ownerToken);
    assert.equal(await releaseBackupLock({ rootDir: backupDir, ownerToken: winners[0].lock.ownerToken, now: clock }), true);

    // 3. Stalled backup writer past expiry (even with NO replacement owner!) MUST return lease_lost and NOT update latest-verified.json!
    nowMs = t0;
    const baseRev = { ...makeRevision(), id: 'rev-base', revisionNumber: 1, status: 'PUBLISHED' };
    const media = makeMedia();
    const okSource = {
      async readObjectForInspection({ storageKey }) {
        if (storageKey === 'public/team/cloud.png') return { bytes: TINY_PNG, sizeBytes: TINY_PNG.length };
        if (storageKey === 'private/shared/asset.webp') return { bytes: SHARED_WEBP, sizeBytes: SHARED_WEBP.length };
        return null;
      },
    };
    const baseRun = await runPersistentBackupCycle({
      storeRootDir: backupDir,
      activeRevision: baseRev,
      draftRevision: null,
      allMedia: media,
      sourceStorage: okSource,
      now: clock,
    });
    assert.equal(baseRun.status, 'complete');
    const latestBefore = JSON.parse(await fs.readFile(path.join(backupDir, 'latest-verified.json'), 'utf8'));

    const stalledRun = await runPersistentBackupCycle({
      storeRootDir: backupDir,
      activeRevision: { ...baseRev, id: 'rev-stalled', revisionNumber: 2 },
      draftRevision: null,
      allMedia: media,
      sourceStorage: okSource,
      leaseMs: 1_000,
      now: clock,
      onBeforeFinalize: () => {
        // Advance clock to EXACT expiry boundary with NO replacement owner!
        nowMs += 1_000;
      },
    });
    assert.equal(stalledRun.status, 'lease_lost');
    const latestAfter = JSON.parse(await fs.readFile(path.join(backupDir, 'latest-verified.json'), 'utf8'));
    assert.deepEqual(latestAfter.runIds, latestBefore.runIds);
  } finally {
    await fs.rm(backupDir, { recursive: true, force: true });
  }
});

test('R6-02: cleanup aborts with zero deletions on corrupt, malformed, missing-when-nonempty, or mismatched latest-verified.json', async () => {
  const backupDir = await fs.mkdtemp(path.join(os.tmpdir(), 'de-r6-02-index-'));
  try {
    const objectsDir = path.join(backupDir, 'objects');
    const samplePath = path.join(objectsDir, 'sample');
    const latestPath = path.join(backupDir, 'latest-verified.json');
    const gcStatePath = path.join(backupDir, 'orphan-gc-state.json');
    await fs.mkdir(objectsDir, { recursive: true });
    await fs.writeFile(samplePath, Buffer.from('protected-sample-bytes'), 'utf8');

    // 1. Exact audit repro: corrupt JSON in latest-verified.json + 1 dummy object + 0 manifests + dryRun=false + grace=0
    await fs.writeFile(latestPath, '{corrupt-json', 'utf8');
    const corruptRes = await reclaimUnusedBackupObjects({
      storeRootDir: backupDir,
      dryRun: false,
      gracePeriodMs: 0,
    });
    assert.equal(corruptRes.status, 'aborted');
    assert.equal(corruptRes.deletedKeys.length, 0);
    assert.equal(await fs.readFile(samplePath, 'utf8'), 'protected-sample-bytes');
    await assert.rejects(() => fs.stat(gcStatePath), 'aborted scan must NOT advance orphan-gc-state.json');

    // 2. Missing runIds
    await fs.writeFile(latestPath, JSON.stringify({ updatedAt: '2027-01-01T00:00:00.000Z' }), 'utf8');
    assert.equal((await reclaimUnusedBackupObjects({ storeRootDir: backupDir, dryRun: false, gracePeriodMs: 0 })).status, 'aborted');
    assert.equal(await fs.readFile(samplePath, 'utf8'), 'protected-sample-bytes');

    // 3. Wrong type for runIds / empty string entry
    await fs.writeFile(latestPath, JSON.stringify({ runIds: 'not-an-array' }), 'utf8');
    assert.equal((await reclaimUnusedBackupObjects({ storeRootDir: backupDir, dryRun: false, gracePeriodMs: 0 })).status, 'aborted');
    await fs.writeFile(latestPath, JSON.stringify({ runIds: [''] }), 'utf8');
    assert.equal((await reclaimUnusedBackupObjects({ storeRootDir: backupDir, dryRun: false, gracePeriodMs: 0 })).status, 'aborted');
    assert.equal(await fs.readFile(samplePath, 'utf8'), 'protected-sample-bytes');

    // 4. Pinned runId missing from snapshots/
    await fs.writeFile(latestPath, JSON.stringify({ runIds: ['missing-run-id'] }), 'utf8');
    assert.equal((await reclaimUnusedBackupObjects({ storeRootDir: backupDir, dryRun: false, gracePeriodMs: 0 })).status, 'aborted');
    assert.equal(await fs.readFile(samplePath, 'utf8'), 'protected-sample-bytes');

    // 5. Missing latest-verified.json while objects exist -> blocked!
    await fs.unlink(latestPath);
    assert.equal((await reclaimUnusedBackupObjects({ storeRootDir: backupDir, dryRun: false, gracePeriodMs: 0 })).status, 'aborted');
    assert.equal(await fs.readFile(samplePath, 'utf8'), 'protected-sample-bytes');

    // 6. Valid uninitialized empty store (no index, no snapshots, no objects) -> safe no-op complete!
    await fs.unlink(samplePath);
    const emptyRes = await reclaimUnusedBackupObjects({ storeRootDir: backupDir, dryRun: false, gracePeriodMs: 0 });
    assert.equal(emptyRes.status, 'complete');
    assert.equal(emptyRes.candidateCount, 0);
    assert.equal(emptyRes.deletedKeys.length, 0);

    // 7. Index corrupted AFTER discovery before the first deletion -> abort with zero deletions!
    await fs.writeFile(samplePath, Buffer.from('post-scan-protected'), 'utf8');
    const postScanSnapDir = path.join(backupDir, 'snapshots');
    await fs.mkdir(postScanSnapDir, { recursive: true });
    await fs.writeFile(
      path.join(postScanSnapDir, 'snap-ok.json'),
      JSON.stringify({ runId: 'snap-ok', copiedObjects: [] }),
      'utf8'
    );
    await fs.writeFile(latestPath, JSON.stringify({ runIds: ['snap-ok'] }), 'utf8');
    const midCorrupt = await reclaimUnusedBackupObjects({
      storeRootDir: backupDir,
      dryRun: false,
      gracePeriodMs: 0,
      onBeforeDelete: async () => {
        await fs.writeFile(latestPath, '{corrupted-mid-scan', 'utf8');
      },
    });
    assert.equal(midCorrupt.status, 'aborted');
    assert.equal(midCorrupt.deletedKeys.length, 0);
    assert.equal(await fs.readFile(samplePath, 'utf8'), 'post-scan-protected');
  } finally {
    await fs.rm(backupDir, { recursive: true, force: true });
  }
});

test('R7-01: snapshot pruning stops immediately after lease expiry (with and without replacement owner) and preserves healthy retention', async () => {
  const backupDir = await fs.mkdtemp(path.join(os.tmpdir(), 'de-r7-01-prune-'));
  try {
    const snapshotsDir = path.join(backupDir, 'snapshots');
    const runsDir = path.join(backupDir, 'runs');
    await fs.mkdir(snapshotsDir, { recursive: true });
    await fs.mkdir(runsDir, { recursive: true });

    const seedOldRun = async (runId, finishedAt) => {
      await fs.writeFile(path.join(snapshotsDir, `${runId}.json`), JSON.stringify({ runId, copiedObjects: [] }), 'utf8');
      await fs.writeFile(
        path.join(runsDir, `${runId}.json`),
        JSON.stringify({
          runId,
          role: 'active',
          revisionId: `rev-${runId}`,
          revisionNumber: 1,
          status: 'complete',
          startedAt: finishedAt,
          finishedAt,
          elapsedMs: 1,
          expectedUniqueAssets: 0,
          copiedUniqueAssets: 0,
          totalReferences: 0,
          failedKeys: [],
          snapshotKey: `snapshots/${runId}.json`,
          location: backupDir,
        }),
        'utf8'
      );
    };

    const currentRev = {
      ...makeRevision(),
      id: 'rev-curr',
      revisionNumber: 10,
      status: 'PUBLISHED',
      content: { ...makeRevision().content, team: [], projects: [] },
    };
    const noopSource = { async readObjectForInspection() { return null; } };

    // Seed 2 old snapshots beyond retentionDays=30 and 1 recent snapshot (minCompleteToKeep=1)
    await seedOldRun('old-1', '2026-10-01T00:00:00.000Z');
    await seedOldRun('old-2', '2026-10-02T00:00:00.000Z');

    // Case 1: Lease expires RIGHT AFTER publication (no replacement owner) -> old-1 & old-2 MUST survive!
    const t0 = Date.parse('2027-01-01T12:00:00.000Z');
    let nowMs = t0;
    const clock = () => new Date(nowMs);
    const expiredRun = await runPersistentBackupCycle({
      storeRootDir: backupDir,
      activeRevision: currentRev,
      draftRevision: null,
      allMedia: [],
      sourceStorage: noopSource,
      retentionDays: 30,
      minCompleteToKeep: 1,
      leaseMs: 1_000,
      heartbeatIntervalMs: 0,
      now: clock,
      onBeforePruneRun: async () => {
        nowMs = t0 + 60_000;
      },
    });
    assert.equal(expiredRun.prunedRunIds.length, 0, 'expired runner must NOT prune snapshots');
    assert.equal(expiredRun.pruningInterrupted, true);
    assert.ok(await fs.stat(path.join(snapshotsDir, 'old-1.json')));
    assert.ok(await fs.stat(path.join(snapshotsDir, 'old-2.json')));

    // Case 2: Replacement owner takes over after expiry -> 0 pruned, winner lock untouched!
    nowMs = t0;
    let winnerToken = null;
    const takenOverRun = await runPersistentBackupCycle({
      storeRootDir: backupDir,
      activeRevision: currentRev,
      draftRevision: null,
      allMedia: [],
      sourceStorage: noopSource,
      retentionDays: 30,
      minCompleteToKeep: 1,
      leaseMs: 1_000,
      heartbeatIntervalMs: 0,
      now: clock,
      onBeforePruneRun: async ({ rootDir }) => {
        nowMs = t0 + 60_000;
        const take = await acquireBackupLock({ rootDir, cycleId: 'winner', purpose: 'backup', leaseMs: 60_000, now: clock });
        assert.equal(take.acquired, true);
        winnerToken = take.lock.ownerToken;
      },
    });
    assert.equal(takenOverRun.prunedRunIds.length, 0);
    assert.equal(takenOverRun.pruningInterrupted, true);
    const lockJson = JSON.parse(await fs.readFile(path.join(backupDir, 'backup.lock'), 'utf8'));
    assert.equal(lockJson.ownerToken, winnerToken);
    assert.equal(await releaseBackupLock({ rootDir: backupDir, ownerToken: winnerToken, now: clock }), true);

    // Case 3: Lease expires AFTER 1st deletion -> exactly 1 pruned, 2nd survives!
    nowMs = t0;
    let pruneCalls = 0;
    const partialRun = await runPersistentBackupCycle({
      storeRootDir: backupDir,
      activeRevision: currentRev,
      draftRevision: null,
      allMedia: [],
      sourceStorage: noopSource,
      retentionDays: 30,
      minCompleteToKeep: 1,
      leaseMs: 1_000,
      heartbeatIntervalMs: 0,
      now: clock,
      onBeforePruneRun: async () => {
        pruneCalls += 1;
        if (pruneCalls === 2) {
          nowMs = t0 + 60_000;
        }
      },
    });
    assert.equal(partialRun.prunedRunIds.length, 1);
    assert.equal(partialRun.pruningInterrupted, true);
    assert.equal(partialRun.pruningInterruption?.reason, 'lease_lost');

    // Case 4: Healthy run finishes pruning remaining eligible old snapshot while keeping latest!
    nowMs = t0;
    const healthyRun = await runPersistentBackupCycle({
      storeRootDir: backupDir,
      activeRevision: currentRev,
      draftRevision: null,
      allMedia: [],
      sourceStorage: noopSource,
      retentionDays: 30,
      minCompleteToKeep: 1,
      leaseMs: 60_000,
      heartbeatIntervalMs: 0,
      now: clock,
    });
    assert.equal(healthyRun.status, 'complete');
    assert.equal(Boolean(healthyRun.pruningInterrupted), false);
    assert.equal(healthyRun.prunedRunIds.length, 1);
    await assert.rejects(() => fs.stat(path.join(snapshotsDir, 'old-1.json')));
    await assert.rejects(() => fs.stat(path.join(snapshotsDir, 'old-2.json')));
    for (const id of healthyRun.latestVerifiedRunIds) {
      assert.ok(await fs.stat(path.join(snapshotsDir, `${id}.json`)));
    }
  } finally {
    await fs.rm(backupDir, { recursive: true, force: true });
  }
});

test('R8-01: invalid/missing finishedAt timestamps abort retention before any deletion across Cases A-D', async () => {
  const noopSource = { async readObjectForInspection() { return null; } };
  const currentRev = {
    ...makeRevision(),
    id: 'rev-r8-01',
    revisionNumber: 20,
    status: 'PUBLISHED',
    content: { ...makeRevision().content, team: [], projects: [] },
  };
  const nowIso = '2027-01-01T12:00:00.000Z';
  const t0 = Date.parse(nowIso);
  const cutoffMs = t0 - 30 * 24 * 60 * 60 * 1000;

  async function seedRun(backupDir, runId, finishedAtField, overridePresent = true) {
    const snapshotsDir = path.join(backupDir, 'snapshots');
    const runsDir = path.join(backupDir, 'runs');
    await fs.mkdir(snapshotsDir, { recursive: true });
    await fs.mkdir(runsDir, { recursive: true });
    const snapBytes = JSON.stringify({ runId, schemaVersion: 1 });
    await fs.writeFile(path.join(snapshotsDir, `${runId}.json`), snapBytes, 'utf8');
    const rec = {
      cycleId: `cyc-${runId}`,
      runId,
      target: 'active',
      status: 'complete',
      startedAt: '2026-10-01T00:00:00.000Z',
      elapsedMs: 1,
      expectedUniqueAssets: 0,
      copiedUniqueAssets: 0,
      totalReferences: 0,
      failedKeys: [],
      snapshotKey: `snapshots/${runId}.json`,
      location: backupDir,
    };
    if (overridePresent) rec.finishedAt = finishedAtField;
    const ledgerBytes = JSON.stringify(rec);
    await fs.writeFile(path.join(runsDir, `${runId}.json`), ledgerBytes, 'utf8');
    return { snapBytes, ledgerBytes };
  }

  async function snapshotInventory(backupDir, runIds) {
    const map = {};
    for (const id of runIds) {
      map[id] = {
        snap: await fs.readFile(path.join(backupDir, 'snapshots', `${id}.json`), 'utf8'),
        ledger: await fs.readFile(path.join(backupDir, 'runs', `${id}.json`), 'utf8'),
      };
    }
    return map;
  }

  // Case A: malformed, missing, null, blank, non-string, invalid-date, and impossible calendar date
  const badValues = [
    { label: 'missing', present: false, value: undefined },
    { label: 'null', present: true, value: null },
    { label: 'blank', present: true, value: '   ' },
    { label: 'non-string', present: true, value: 12345 },
    { label: 'invalid-date', present: true, value: 'invalid-date' },
    { label: 'impossible-calendar', present: true, value: '2026-02-30T00:00:00.000Z' },
  ];

  for (const bad of badValues) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), `de-r8-01-a-${bad.label}-`));
    try {
      await seedRun(dir, 'bad-1', bad.value, bad.present);
      await seedRun(dir, 'bad-2', 'invalid-date', true);
      const before = await snapshotInventory(dir, ['bad-1', 'bad-2']);

      const res = await runPersistentBackupCycle({
        storeRootDir: dir,
        activeRevision: currentRev,
        draftRevision: null,
        allMedia: [],
        sourceStorage: noopSource,
        retentionDays: 30,
        minCompleteToKeep: 1,
        leaseMs: 60_000,
        heartbeatIntervalMs: 0,
        now: () => new Date(t0),
      });

      assert.equal(res.status, 'incomplete', `Case A (${bad.label}): status must be incomplete`);
      assert.equal(res.pruningInterrupted, true, `Case A (${bad.label}): pruningInterrupted must be true`);
      assert.equal(res.pruningInterruption?.reason, 'invalid_timestamp', `Case A (${bad.label}): reason`);
      assert.equal(res.prunedRunIds.length, 0, `Case A (${bad.label}): zero pruned`);
      assert.ok(res.pruningInterruption?.invalidRunIds?.includes('bad-1'), `Case A (${bad.label}): reports bad-1`);
      assert.ok(res.pruningInterruption?.invalidRunIds?.includes('bad-2'), `Case A (${bad.label}): reports bad-2`);
      // New verified backup index still published safely
      assert.ok(res.latestVerifiedRunIds.length >= 1);
      const after = await snapshotInventory(dir, ['bad-1', 'bad-2']);
      assert.deepEqual(after, before, `Case A (${bad.label}): historical files untouched`);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }

  // Case B: mixed valid expired + invalid + protected recent (invalid FIRST and LAST)
  for (const order of ['first', 'last']) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), `de-r8-01-b-${order}-`));
    try {
      const idExpired = order === 'first' ? 'z-valid-expired' : 'a-valid-expired';
      const idInvalid = order === 'first' ? 'a-invalid-run' : 'z-invalid-run';
      const idRecent = 'm-valid-recent';
      await seedRun(dir, idExpired, '2026-10-01T00:00:00.000Z');
      await seedRun(dir, idInvalid, 'invalid-date');
      await seedRun(dir, idRecent, new Date(t0 - 1_000).toISOString());
      const before = await snapshotInventory(dir, [idExpired, idInvalid, idRecent]);

      const res = await runPersistentBackupCycle({
        storeRootDir: dir,
        activeRevision: currentRev,
        draftRevision: null,
        allMedia: [],
        sourceStorage: noopSource,
        retentionDays: 30,
        minCompleteToKeep: 1,
        leaseMs: 60_000,
        heartbeatIntervalMs: 0,
        now: () => new Date(t0),
      });

      assert.equal(res.status, 'incomplete', `Case B (${order}): must stop before any deletion`);
      assert.equal(res.pruningInterruption?.reason, 'invalid_timestamp');
      assert.equal(res.prunedRunIds.length, 0);
      assert.deepEqual(await snapshotInventory(dir, [idExpired, idInvalid, idRecent]), before);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }

  // Case C: cutoff boundary (-1ms, exact, +1ms) and min-retention pinning
  const dirC = await fs.mkdtemp(path.join(os.tmpdir(), 'de-r8-01-c-'));
  try {
    await seedRun(dirC, 'before-cutoff', new Date(cutoffMs - 1).toISOString());
    await seedRun(dirC, 'at-cutoff', new Date(cutoffMs).toISOString());
    await seedRun(dirC, 'after-cutoff', new Date(cutoffMs + 1).toISOString());

    const resC = await runPersistentBackupCycle({
      storeRootDir: dirC,
      activeRevision: currentRev,
      draftRevision: null,
      allMedia: [],
      sourceStorage: noopSource,
      retentionDays: 30,
      minCompleteToKeep: 1,
      leaseMs: 60_000,
      heartbeatIntervalMs: 0,
      now: () => new Date(t0),
    });

    assert.equal(resC.status, 'complete');
    assert.deepEqual(resC.prunedRunIds, ['before-cutoff']);
    assert.ok(await fs.stat(path.join(dirC, 'snapshots', 'at-cutoff.json')));
    assert.ok(await fs.stat(path.join(dirC, 'snapshots', 'after-cutoff.json')));

    // Case D: repair invalid fixture -> rerun prunes expected set; second pass removes nothing further
    await seedRun(dirC, 'repair-me', 'invalid-date');
    const blocked = await runPersistentBackupCycle({
      storeRootDir: dirC,
      activeRevision: currentRev,
      draftRevision: null,
      allMedia: [],
      sourceStorage: noopSource,
      retentionDays: 30,
      minCompleteToKeep: 1,
      leaseMs: 60_000,
      heartbeatIntervalMs: 0,
      now: () => new Date(t0),
    });
    assert.equal(blocked.status, 'incomplete');
    assert.equal(blocked.pruningInterruption?.reason, 'invalid_timestamp');
    assert.equal(blocked.prunedRunIds.length, 0);

    // Repair only the disposable fixture ledger timestamp to known expired date
    await seedRun(dirC, 'repair-me', '2026-10-01T00:00:00.000Z');
    const repaired = await runPersistentBackupCycle({
      storeRootDir: dirC,
      activeRevision: currentRev,
      draftRevision: null,
      allMedia: [],
      sourceStorage: noopSource,
      retentionDays: 30,
      minCompleteToKeep: 1,
      leaseMs: 60_000,
      heartbeatIntervalMs: 0,
      now: () => new Date(t0),
    });
    assert.equal(repaired.status, 'complete');
    assert.deepEqual(repaired.prunedRunIds, ['repair-me']);

    const secondPass = await runPersistentBackupCycle({
      storeRootDir: dirC,
      activeRevision: currentRev,
      draftRevision: null,
      allMedia: [],
      sourceStorage: noopSource,
      retentionDays: 30,
      minCompleteToKeep: 1,
      leaseMs: 60_000,
      heartbeatIntervalMs: 0,
      now: () => new Date(t0),
    });
    assert.equal(secondPass.status, 'complete');
    assert.equal(secondPass.prunedRunIds.length, 0);
  } finally {
    await fs.rm(dirC, { recursive: true, force: true });
  }
});
