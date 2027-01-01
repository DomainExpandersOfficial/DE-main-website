import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { SiteContent } from './schema.js';
import type { MediaAssetRecord, MediaVisibility, RevisionRecord } from './types.js';

export interface CloudAssetManifestEntry {
  mediaId: string;
  ownerCollection: 'team' | 'projects';
  ownerRecordId: string;
  storageKey: string;
  visibility: 'PUBLIC' | 'PRIVATE';
  status: string;
  mimeType: string;
  sizeBytes: number | null;
  sha256: string | null;
}

export interface ExternalMediaRef {
  ownerCollection: 'team' | 'projects';
  ownerRecordId: string;
  url: string;
}

export interface RevisionMediaInventory {
  status: 'complete' | 'incomplete';
  revisionId: string;
  revisionNumber: number;
  cloudAssets: CloudAssetManifestEntry[];
  externalRefs: ExternalMediaRef[];
  missingMediaIds: { ownerCollection: 'team' | 'projects'; ownerRecordId: string; mediaId: string; reason: string }[];
  counts: {
    cloudAssets: number;
    externalRefs: number;
    missingAssets: number;
  };
}

/**
 * NEW-07: Builds a durable cloud-media recovery manifest for a specific revision.
 * Uses stable media IDs, storage keys, sizes, MIME types, and SHA-256 checksums —
 * NEVER stores expiring signed URLs as backup data.
 */
export function buildRevisionMediaInventory(
  revision: RevisionRecord,
  allMedia: MediaAssetRecord[]
): RevisionMediaInventory {
  const byId = new Map(allMedia.map((m) => [m.id, m]));
  const cloudAssets: CloudAssetManifestEntry[] = [];
  const externalRefs: ExternalMediaRef[] = [];
  const missingMediaIds: RevisionMediaInventory['missingMediaIds'] = [];

  const inspectRecord = (
    ownerCollection: 'team' | 'projects',
    ownerRecordId: string,
    mediaId: string | undefined,
    legacyUrl: string | undefined
  ) => {
    if (mediaId) {
      const asset = byId.get(mediaId);
      if (!asset) {
        missingMediaIds.push({ ownerCollection, ownerRecordId, mediaId, reason: 'media_record_not_found' });
        return;
      }
      if (asset.status !== 'READY') {
        missingMediaIds.push({ ownerCollection, ownerRecordId, mediaId, reason: `media_status_${asset.status.toLowerCase()}` });
        return;
      }
      cloudAssets.push({
        mediaId: asset.id,
        ownerCollection,
        ownerRecordId,
        storageKey: asset.storageKey,
        visibility: asset.visibility,
        status: asset.status,
        mimeType: asset.mimeType,
        sizeBytes: asset.actualSizeBytes ?? asset.expectedSizeBytes,
        sha256: asset.sha256,
      });
      return;
    }

    if (legacyUrl && /^https?:\/\//i.test(legacyUrl)) {
      externalRefs.push({ ownerCollection, ownerRecordId, url: legacyUrl });
    }
  };

  for (const m of revision.content.team ?? []) {
    inspectRecord('team', m.id, m.mediaId, m.photoUrl);
  }
  for (const p of revision.content.projects ?? []) {
    inspectRecord('projects', p.id, p.mediaId, p.imageUrl);
  }

  return {
    status: missingMediaIds.length === 0 ? 'complete' : 'incomplete',
    revisionId: revision.id,
    revisionNumber: revision.revisionNumber,
    cloudAssets,
    externalRefs,
    missingMediaIds,
    counts: {
      cloudAssets: cloudAssets.length,
      externalRefs: externalRefs.length,
      missingAssets: missingMediaIds.length,
    },
  };
}

export interface BackupObjectStore {
  putObject(backupKey: string, bytes: Buffer): Promise<void>;
  getObject(backupKey: string): Promise<Buffer | null>;
}

export interface CopiedBackupObject {
  mediaId: string;
  storageKey: string;
  backupKey: string;
  visibility: MediaVisibility;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  verifiedAt: string;
}

export interface CloudBackupFailure {
  mediaId: string;
  storageKey: string;
  reason: string;
}

export interface CloudBackupSnapshot {
  schemaVersion: 1;
  runId: string;
  status: 'complete' | 'incomplete';
  retirePreviousBackup: boolean;
  startedAt: string;
  finishedAt: string;
  elapsedMs: number;
  revision: {
    id: string;
    siteKey: string;
    revisionNumber: number;
    content: SiteContent;
  };
  inventory: RevisionMediaInventory;
  copiedObjects: CopiedBackupObject[];
  failures: CloudBackupFailure[];
  counts: {
    uniqueAssetsCopied: number;
    totalReferences: number;
    missingInInventory: number;
    failedCopies: number;
  };
}

export interface CloudRestoreReport {
  ok: boolean;
  status: 'complete' | 'incomplete';
  runId: string;
  restoredRevisionNumber: number;
  uniqueAssetsRestored: number;
  referencesRewritten: number;
  elapsedMs: number;
  mediaIdMap: Record<string, { mediaId: string; url: string; visibility: MediaVisibility }>;
  failures: CloudBackupFailure[];
  content: SiteContent | null;
}

function sha256Hex(bytes: Buffer): string {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function safeResolveUnder(rootDir: string, backupKey: string): string {
  const root = path.resolve(rootDir);
  const target = path.resolve(root, backupKey);
  if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
    throw new Error(`Invalid backup key path: ${backupKey}`);
  }
  return target;
}

/**
 * Independent filesystem-backed backup store for off-bucket copies & repeatable T05 drills.
 */
export function createFilesystemBackupStore(rootDir: string): BackupObjectStore {
  return {
    async putObject(backupKey, bytes) {
      const target = safeResolveUnder(rootDir, backupKey);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, bytes);
    },
    async getObject(backupKey) {
      const target = safeResolveUnder(rootDir, backupKey);
      try {
        return await fs.readFile(target);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw err;
      }
    },
  };
}

/**
 * R3-05 (4A–4C): Copies actual object bytes for a pinned revision into an independent
 * BackupObjectStore, deduplicating shared assets while preserving every owner reference.
 * Verifies destination byte count and SHA-256 checksum by reading back from the backup store.
 * NEVER sets retirePreviousBackup=true on an incomplete run.
 */
export async function createCloudBackupSnapshot(input: {
  runId: string;
  revision: RevisionRecord;
  allMedia: MediaAssetRecord[];
  sourceStorage: {
    readObjectForInspection(args: {
      storageKey: string;
      visibility: MediaVisibility;
    }): Promise<{ bytes: Buffer; sizeBytes: number } | null>;
  };
  backupStore: BackupObjectStore;
}): Promise<CloudBackupSnapshot> {
  const startMs = Date.now();
  const startedAt = new Date(startMs).toISOString();
  const inventory = buildRevisionMediaInventory(input.revision, input.allMedia);

  const uniqueAssets = new Map<string, CloudAssetManifestEntry>();
  for (const entry of inventory.cloudAssets) {
    if (!uniqueAssets.has(entry.mediaId)) {
      uniqueAssets.set(entry.mediaId, entry);
    }
  }

  const copiedObjects: CopiedBackupObject[] = [];
  const failures: CloudBackupFailure[] = [];

  for (const asset of uniqueAssets.values()) {
    const src = await input.sourceStorage
      .readObjectForInspection({ storageKey: asset.storageKey, visibility: asset.visibility })
      .catch(() => null);
    if (!src) {
      failures.push({ mediaId: asset.mediaId, storageKey: asset.storageKey, reason: 'source_object_missing' });
      continue;
    }

    const expectedSha = asset.sha256 ? asset.sha256.toLowerCase() : sha256Hex(src.bytes);
    const actualSourceSha = sha256Hex(src.bytes);
    if (actualSourceSha !== expectedSha) {
      failures.push({ mediaId: asset.mediaId, storageKey: asset.storageKey, reason: 'source_checksum_mismatch' });
      continue;
    }
    if (asset.sizeBytes !== null && src.sizeBytes !== asset.sizeBytes) {
      failures.push({ mediaId: asset.mediaId, storageKey: asset.storageKey, reason: 'source_size_mismatch' });
      continue;
    }

    const backupKey = `objects/${asset.visibility.toLowerCase()}/${asset.storageKey}`;
    await input.backupStore.putObject(backupKey, src.bytes);

    // Read-back verification from the independent backup destination (4B).
    const readBack = await input.backupStore.getObject(backupKey);
    if (!readBack) {
      failures.push({ mediaId: asset.mediaId, storageKey: asset.storageKey, reason: 'backup_readback_missing' });
      continue;
    }
    if (readBack.length !== src.bytes.length || sha256Hex(readBack) !== expectedSha) {
      failures.push({ mediaId: asset.mediaId, storageKey: asset.storageKey, reason: 'backup_checksum_mismatch' });
      continue;
    }

    copiedObjects.push({
      mediaId: asset.mediaId,
      storageKey: asset.storageKey,
      backupKey,
      visibility: asset.visibility,
      mimeType: asset.mimeType,
      sizeBytes: readBack.length,
      sha256: expectedSha,
      verifiedAt: new Date().toISOString(),
    });
  }

  const isComplete = inventory.missingMediaIds.length === 0 && failures.length === 0;
  const finishedAt = new Date().toISOString();
  const snapshot: CloudBackupSnapshot = {
    schemaVersion: 1,
    runId: input.runId,
    status: isComplete ? 'complete' : 'incomplete',
    // 4C: Never retire the previous verified backup after an incomplete run.
    retirePreviousBackup: isComplete,
    startedAt,
    finishedAt,
    elapsedMs: Date.now() - startMs,
    revision: {
      id: input.revision.id,
      siteKey: input.revision.siteKey,
      revisionNumber: input.revision.revisionNumber,
      content: structuredClone(input.revision.content),
    },
    inventory,
    copiedObjects,
    failures,
    counts: {
      uniqueAssetsCopied: copiedObjects.length,
      totalReferences: inventory.cloudAssets.length,
      missingInInventory: inventory.missingMediaIds.length,
      failedCopies: failures.length,
    },
  };

  await input.backupStore.putObject(
    `snapshots/${input.runId}.json`,
    Buffer.from(JSON.stringify(snapshot, null, 2), 'utf8')
  );

  return snapshot;
}

/**
 * R3-05 (4D, T05): Restores a pinned revision using ONLY the independent backup store.
 * Accepts NO sourceStorage handle, guaranteeing recovery cannot silently fall back
 * to the unavailable primary bucket. Verifies ALL copied bytes & SHA-256 checksums
 * BEFORE performing any target write.
 */
export async function restoreCloudBackupWithoutSource(input: {
  snapshot: CloudBackupSnapshot;
  backupStore: BackupObjectStore;
  targetStorage: {
    writeObject(args: {
      storageKey: string;
      visibility: MediaVisibility;
      mimeType: string;
      bytes: Buffer;
    }): Promise<{ url: string }>;
  };
  createMediaRecord: (asset: CopiedBackupObject) => Promise<{
    mediaId: string;
    storageKey: string;
    visibility: MediaVisibility;
  }>;
}): Promise<CloudRestoreReport> {
  const startMs = Date.now();
  const failures: CloudBackupFailure[] = [];

  if (input.snapshot.status !== 'complete') {
    return {
      ok: false,
      status: 'incomplete',
      runId: input.snapshot.runId,
      restoredRevisionNumber: input.snapshot.revision.revisionNumber,
      uniqueAssetsRestored: 0,
      referencesRewritten: 0,
      elapsedMs: Date.now() - startMs,
      mediaIdMap: {},
      failures: [
        ...input.snapshot.failures,
        { mediaId: '*', storageKey: '*', reason: 'snapshot_marked_incomplete' },
      ],
      content: null,
    };
  }

  // Phase 1: Verify every copied object exists & matches recorded size + SHA-256 BEFORE writing anything!
  const verifiedBytes = new Map<string, { asset: CopiedBackupObject; bytes: Buffer }>();
  const copiedById = new Map(input.snapshot.copiedObjects.map((o) => [o.mediaId, o]));

  for (const ref of input.snapshot.inventory.cloudAssets) {
    if (verifiedBytes.has(ref.mediaId)) continue;
    const copied = copiedById.get(ref.mediaId);
    if (!copied) {
      failures.push({ mediaId: ref.mediaId, storageKey: ref.storageKey, reason: 'missing_from_copied_objects' });
      continue;
    }
    const bytes = await input.backupStore.getObject(copied.backupKey);
    if (!bytes) {
      failures.push({ mediaId: ref.mediaId, storageKey: copied.storageKey, reason: 'backup_object_missing' });
      continue;
    }
    if (bytes.length !== copied.sizeBytes) {
      failures.push({ mediaId: ref.mediaId, storageKey: copied.storageKey, reason: 'backup_size_mismatch' });
      continue;
    }
    if (sha256Hex(bytes) !== copied.sha256.toLowerCase()) {
      failures.push({ mediaId: ref.mediaId, storageKey: copied.storageKey, reason: 'backup_checksum_mismatch' });
      continue;
    }
    verifiedBytes.set(ref.mediaId, { asset: copied, bytes });
  }

  if (failures.length > 0) {
    return {
      ok: false,
      status: 'incomplete',
      runId: input.snapshot.runId,
      restoredRevisionNumber: input.snapshot.revision.revisionNumber,
      uniqueAssetsRestored: 0,
      referencesRewritten: 0,
      elapsedMs: Date.now() - startMs,
      mediaIdMap: {},
      failures,
      content: null,
    };
  }

  // Phase 2: Write each unique asset once into empty target storage & rebuild media IDs.
  const mediaIdMap: Record<string, { mediaId: string; url: string; visibility: MediaVisibility }> = {};
  for (const [oldId, { asset, bytes }] of verifiedBytes.entries()) {
    const newRec = await input.createMediaRecord(asset);
    const written = await input.targetStorage.writeObject({
      storageKey: newRec.storageKey,
      visibility: newRec.visibility,
      mimeType: asset.mimeType,
      bytes,
    });
    mediaIdMap[oldId] = {
      mediaId: newRec.mediaId,
      url: written.url,
      visibility: newRec.visibility,
    };
  }

  // Phase 3: Rewrite EVERY owner reference (including shared assets referenced multiple times).
  const cloned = structuredClone(input.snapshot.revision.content);
  let referencesRewritten = 0;

  for (const m of cloned.team ?? []) {
    if (m.mediaId && mediaIdMap[m.mediaId]) {
      const mapped = mediaIdMap[m.mediaId];
      m.mediaId = mapped.mediaId;
      m.photoUrl = mapped.url;
      referencesRewritten += 1;
    }
  }
  for (const p of cloned.projects ?? []) {
    if (p.mediaId && mediaIdMap[p.mediaId]) {
      const mapped = mediaIdMap[p.mediaId];
      p.mediaId = mapped.mediaId;
      p.imageUrl = mapped.url;
      referencesRewritten += 1;
    }
  }

  return {
    ok: true,
    status: 'complete',
    runId: input.snapshot.runId,
    restoredRevisionNumber: input.snapshot.revision.revisionNumber,
    uniqueAssetsRestored: verifiedBytes.size,
    referencesRewritten,
    elapsedMs: Date.now() - startMs,
    mediaIdMap,
    failures: [],
    content: cloned,
  };
}
