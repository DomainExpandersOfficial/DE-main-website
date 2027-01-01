import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  createCloudBackupSnapshot,
  createFilesystemBackupStore,
  restoreCloudBackupWithoutSource,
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
