import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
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
    readObject?: (args: {
      storageKey: string;
      visibility: MediaVisibility;
    }) => Promise<{ bytes: Buffer; sizeBytes: number } | null>;
    deleteObject?: (args: {
      storageKey: string;
      visibility: MediaVisibility;
    }) => Promise<void>;
  };
  createMediaRecord: (asset: CopiedBackupObject) => Promise<{
    mediaId: string;
    storageKey: string;
    visibility: MediaVisibility;
  }>;
  markMediaReady?: (args: {
    mediaId: string;
    sizeBytes: number;
    sha256: string;
    mimeType: string;
  }) => Promise<void>;
  markMediaFailed?: (args: { mediaId: string; reason: string }) => Promise<void>;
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
    if (!copied.sizeBytes || copied.sizeBytes <= 0 || !/^[a-f0-9]{64}$/i.test(copied.sha256)) {
      failures.push({ mediaId: ref.mediaId, storageKey: copied.storageKey, reason: 'incomplete_integrity_metadata' });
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

  // Phase 2 (R5-03): Create PENDING record -> upload -> verify read-back size+SHA-256 -> mark READY.
  // Never mark a media record READY before its destination bytes are written and verified!
  const mediaIdMap: Record<string, { mediaId: string; url: string; visibility: MediaVisibility }> = {};
  for (const [oldId, { asset, bytes }] of verifiedBytes.entries()) {
    const newRec = await input.createMediaRecord(asset);
    let written: { url: string };
    try {
      written = await input.targetStorage.writeObject({
        storageKey: newRec.storageKey,
        visibility: newRec.visibility,
        mimeType: asset.mimeType,
        bytes,
      });
    } catch {
      await input.markMediaFailed?.({ mediaId: newRec.mediaId, reason: 'target_upload_failed' }).catch(() => undefined);
      await input.targetStorage.deleteObject?.({ storageKey: newRec.storageKey, visibility: newRec.visibility }).catch(() => undefined);
      failures.push({ mediaId: oldId, storageKey: newRec.storageKey, reason: 'target_upload_failed' });
      continue;
    }

    if (input.targetStorage.readObject) {
      let readBack: { bytes: Buffer; sizeBytes: number } | null = null;
      try {
        readBack = await input.targetStorage.readObject({
          storageKey: newRec.storageKey,
          visibility: newRec.visibility,
        });
      } catch {
        readBack = null;
      }

      const expectedSha = asset.sha256.toLowerCase();
      if (!readBack) {
        await input.markMediaFailed?.({ mediaId: newRec.mediaId, reason: 'target_readback_missing' }).catch(() => undefined);
        await input.targetStorage.deleteObject?.({ storageKey: newRec.storageKey, visibility: newRec.visibility }).catch(() => undefined);
        failures.push({ mediaId: oldId, storageKey: newRec.storageKey, reason: 'target_readback_missing' });
        continue;
      }
      if (readBack.bytes.length !== bytes.length) {
        await input.markMediaFailed?.({ mediaId: newRec.mediaId, reason: 'target_size_mismatch' }).catch(() => undefined);
        await input.targetStorage.deleteObject?.({ storageKey: newRec.storageKey, visibility: newRec.visibility }).catch(() => undefined);
        failures.push({ mediaId: oldId, storageKey: newRec.storageKey, reason: 'target_size_mismatch' });
        continue;
      }
      if (sha256Hex(readBack.bytes) !== expectedSha) {
        await input.markMediaFailed?.({ mediaId: newRec.mediaId, reason: 'target_checksum_mismatch' }).catch(() => undefined);
        await input.targetStorage.deleteObject?.({ storageKey: newRec.storageKey, visibility: newRec.visibility }).catch(() => undefined);
        failures.push({ mediaId: oldId, storageKey: newRec.storageKey, reason: 'target_checksum_mismatch' });
        continue;
      }
    }

    if (input.markMediaReady) {
      try {
        await input.markMediaReady({
          mediaId: newRec.mediaId,
          sizeBytes: bytes.length,
          sha256: asset.sha256.toLowerCase(),
          mimeType: asset.mimeType,
        });
      } catch {
        await input.markMediaFailed?.({ mediaId: newRec.mediaId, reason: 'mark_ready_failed' }).catch(() => undefined);
        await input.targetStorage.deleteObject?.({ storageKey: newRec.storageKey, visibility: newRec.visibility }).catch(() => undefined);
        failures.push({ mediaId: oldId, storageKey: newRec.storageKey, reason: 'mark_ready_failed' });
        continue;
      }
    }

    mediaIdMap[oldId] = {
      mediaId: newRec.mediaId,
      url: written.url,
      visibility: newRec.visibility,
    };
  }

  if (failures.length > 0) {
    return {
      ok: false,
      status: 'incomplete',
      runId: input.snapshot.runId,
      restoredRevisionNumber: input.snapshot.revision.revisionNumber,
      uniqueAssetsRestored: Object.keys(mediaIdMap).length,
      referencesRewritten: 0,
      elapsedMs: Date.now() - startMs,
      mediaIdMap,
      failures,
      content: null,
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

export interface PersistentBackupRecord {
  runId: string;
  role: 'active' | 'draft';
  revisionId: string;
  revisionNumber: number;
  status: 'complete' | 'incomplete';
  startedAt: string;
  finishedAt: string;
  elapsedMs: number;
  expectedUniqueAssets: number;
  copiedUniqueAssets: number;
  totalReferences: number;
  failedKeys: string[];
  snapshotKey: string;
  location: string;
}

export interface PersistentBackupCycleResult {
  status: 'complete' | 'incomplete' | 'skipped_locked' | 'lease_lost';
  cycleId: string;
  startedAt: string;
  finishedAt: string;
  records: PersistentBackupRecord[];
  alertSent: boolean;
  alertError: string | null;
  prunedRunIds: string[];
  latestVerifiedRunIds: string[];
  skipReason?: 'active_lease' | 'ambiguous_legacy_lock' | 'mutex_busy';
  recoveredFromOwnerToken?: string | null;
  consecutiveSkips?: number;
}

export interface BackupLockRecord {
  ownerToken: string;
  host: string;
  pid: number;
  cycleId: string;
  purpose: 'backup' | 'retention';
  acquiredAt: string;
  heartbeatAt: string;
  leaseExpiresAt: string;
}

export interface BackupLockState {
  consecutiveSkips: number;
  lastSkippedAt: string | null;
  lastRecoveredAt: string | null;
  lastRecoveredFromOwner: string | null;
  lastVerifiedAt: string | null;
  lastAmbiguousAt: string | null;
}

const DEFAULT_LOCK_LEASE_MS = 5 * 60 * 1000;
const DEFAULT_SKIP_ALERT_THRESHOLD = 2;
const LOCK_MUTEX_STALE_MS = 30_000;

function isValidLockRecord(value: unknown): value is BackupLockRecord {
  if (!value || typeof value !== 'object') return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r.ownerToken === 'string' &&
    r.ownerToken.length >= 8 &&
    typeof r.host === 'string' &&
    r.host.length > 0 &&
    typeof r.pid === 'number' &&
    typeof r.cycleId === 'string' &&
    typeof r.acquiredAt === 'string' &&
    typeof r.heartbeatAt === 'string' &&
    typeof r.leaseExpiresAt === 'string' &&
    Number.isFinite(Date.parse(r.leaseExpiresAt))
  );
}

async function atomicWriteJson(filePath: string, data: unknown): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = `${filePath}.${crypto.randomUUID()}.tmp`;
  await fs.writeFile(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  await fs.rename(tmpPath, filePath);
}

async function withLockMutex<T>(rootDir: string, nowFn: () => Date, fn: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false }> {
  const mutexPath = path.join(rootDir, 'backup.lock.mutex');
  const maxAttempts = 20;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      const fh = await fs.open(mutexPath, 'wx');
      await fh.writeFile(JSON.stringify({ at: nowFn().toISOString(), pid: process.pid }), 'utf8');
      await fh.close();
      try {
        const value = await fn();
        return { ok: true, value };
      } finally {
        await fs.rm(mutexPath, { force: true }).catch(() => undefined);
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      // Clear only genuinely abandoned short-lived mutex files (never backup.lock itself!).
      try {
        const stat = await fs.stat(mutexPath);
        if (nowFn().getTime() - stat.mtimeMs > LOCK_MUTEX_STALE_MS) {
          await fs.rm(mutexPath, { force: true }).catch(() => undefined);
          continue;
        }
      } catch {
        continue;
      }
      await new Promise((r) => setTimeout(r, 10 + attempt * 5));
    }
  }
  return { ok: false };
}

async function readLockState(rootDir: string): Promise<BackupLockState> {
  const existing = await readJsonFile<Partial<BackupLockState>>(path.join(rootDir, 'lock-state.json')).catch(() => null);
  return {
    consecutiveSkips: typeof existing?.consecutiveSkips === 'number' ? existing.consecutiveSkips : 0,
    lastSkippedAt: typeof existing?.lastSkippedAt === 'string' ? existing.lastSkippedAt : null,
    lastRecoveredAt: typeof existing?.lastRecoveredAt === 'string' ? existing.lastRecoveredAt : null,
    lastRecoveredFromOwner: typeof existing?.lastRecoveredFromOwner === 'string' ? existing.lastRecoveredFromOwner : null,
    lastVerifiedAt: typeof existing?.lastVerifiedAt === 'string' ? existing.lastVerifiedAt : null,
    lastAmbiguousAt: typeof existing?.lastAmbiguousAt === 'string' ? existing.lastAmbiguousAt : null,
  };
}

export async function acquireBackupLock(input: {
  rootDir: string;
  cycleId: string;
  purpose: 'backup' | 'retention';
  leaseMs?: number;
  skipAlertThreshold?: number;
  now?: () => Date;
}): Promise<
  | { acquired: true; lock: BackupLockRecord; recoveredFromOwnerToken: string | null }
  | {
      acquired: false;
      reason: 'active_lease' | 'ambiguous_legacy_lock' | 'mutex_busy';
      consecutiveSkips: number;
      shouldAlert: boolean;
      existingLock?: BackupLockRecord | null;
    }
> {
  const nowFn = input.now ?? (() => new Date());
  const leaseMs = input.leaseMs ?? DEFAULT_LOCK_LEASE_MS;
  const skipAlertThreshold = Math.max(1, input.skipAlertThreshold ?? DEFAULT_SKIP_ALERT_THRESHOLD);
  const lockPath = path.join(input.rootDir, 'backup.lock');
  const statePath = path.join(input.rootDir, 'lock-state.json');

  await fs.mkdir(input.rootDir, { recursive: true });

  const res = await withLockMutex(input.rootDir, nowFn, async () => {
    const now = nowFn();
    const nowIso = now.toISOString();
    const lockState = await readLockState(input.rootDir);

    let rawContent: string | null = null;
    try {
      rawContent = await fs.readFile(lockPath, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }

    let recoveredFromOwnerToken: string | null = null;

    if (rawContent !== null) {
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(rawContent);
      } catch {
        parsed = null;
      }

      if (!isValidLockRecord(parsed)) {
        // R5-02 (03): Treat malformed or legacy locks (e.g. PID-only 2020 lock) as operator alerts — NEVER blindly delete!
        const nextSkips = lockState.consecutiveSkips + 1;
        await atomicWriteJson(statePath, {
          ...lockState,
          consecutiveSkips: nextSkips,
          lastSkippedAt: nowIso,
          lastAmbiguousAt: nowIso,
        });
        return {
          acquired: false as const,
          reason: 'ambiguous_legacy_lock' as const,
          consecutiveSkips: nextSkips,
          shouldAlert: true,
          existingLock: null,
        };
      }

      const expiresMs = Date.parse(parsed.leaseExpiresAt);
      if (now.getTime() < expiresMs) {
        // Healthy active lease — NEVER delete based on age alone!
        const nextSkips = lockState.consecutiveSkips + 1;
        await atomicWriteJson(statePath, {
          ...lockState,
          consecutiveSkips: nextSkips,
          lastSkippedAt: nowIso,
        });
        return {
          acquired: false as const,
          reason: 'active_lease' as const,
          consecutiveSkips: nextSkips,
          shouldAlert: nextSkips >= skipAlertThreshold,
          existingLock: parsed,
        };
      }

      // Expired lease -> atomic owner-checked takeover!
      recoveredFromOwnerToken = parsed.ownerToken;
    }

    const newLock: BackupLockRecord = {
      ownerToken: crypto.randomUUID(),
      host: os.hostname(),
      pid: process.pid,
      cycleId: input.cycleId,
      purpose: input.purpose,
      acquiredAt: nowIso,
      heartbeatAt: nowIso,
      leaseExpiresAt: new Date(now.getTime() + leaseMs).toISOString(),
    };

    await atomicWriteJson(lockPath, newLock);
    await atomicWriteJson(statePath, {
      ...lockState,
      consecutiveSkips: 0,
      ...(recoveredFromOwnerToken
        ? { lastRecoveredAt: nowIso, lastRecoveredFromOwner: recoveredFromOwnerToken }
        : {}),
    });

    return {
      acquired: true as const,
      lock: newLock,
      recoveredFromOwnerToken,
    };
  });

  if (!res.ok) {
    return {
      acquired: false,
      reason: 'mutex_busy',
      consecutiveSkips: 0,
      shouldAlert: false,
    };
  }
  return res.value;
}

export async function verifyBackupLockOwnership(rootDir: string, ownerToken: string): Promise<boolean> {
  const lockPath = path.join(rootDir, 'backup.lock');
  try {
    const parsed = JSON.parse(await fs.readFile(lockPath, 'utf8'));
    return isValidLockRecord(parsed) && parsed.ownerToken === ownerToken;
  } catch {
    return false;
  }
}

export async function renewBackupLock(input: {
  rootDir: string;
  ownerToken: string;
  leaseMs?: number;
  now?: () => Date;
}): Promise<boolean> {
  const nowFn = input.now ?? (() => new Date());
  const leaseMs = input.leaseMs ?? DEFAULT_LOCK_LEASE_MS;
  const lockPath = path.join(input.rootDir, 'backup.lock');

  const res = await withLockMutex(input.rootDir, nowFn, async () => {
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(await fs.readFile(lockPath, 'utf8'));
    } catch {
      return false;
    }
    if (!isValidLockRecord(parsed) || parsed.ownerToken !== input.ownerToken) {
      return false;
    }
    const now = nowFn();
    const renewed: BackupLockRecord = {
      ...parsed,
      heartbeatAt: now.toISOString(),
      leaseExpiresAt: new Date(now.getTime() + leaseMs).toISOString(),
    };
    await atomicWriteJson(lockPath, renewed);
    return true;
  });

  return res.ok ? res.value : false;
}

export async function releaseBackupLock(input: {
  rootDir: string;
  ownerToken: string;
  now?: () => Date;
}): Promise<boolean> {
  const nowFn = input.now ?? (() => new Date());
  const lockPath = path.join(input.rootDir, 'backup.lock');

  const res = await withLockMutex(input.rootDir, nowFn, async () => {
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(await fs.readFile(lockPath, 'utf8'));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
      return false;
    }
    if (!isValidLockRecord(parsed) || parsed.ownerToken !== input.ownerToken) {
      // NEVER delete another owner's lock!
      return false;
    }
    await fs.rm(lockPath, { force: true });
    return true;
  });

  return res.ok ? res.value : false;
}

function encodeStoragePathForWrite(key: string): string {
  return key
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

/**
 * R4-03 (3.6): Real Supabase Storage target writer for source-denied recovery drills
 * and empty-destination restores. Preserves public/private bucket isolation.
 */
export function createSupabaseTargetStorageAdapter(options: {
  supabaseUrl: string;
  serviceRoleKey: string;
  publicBucket: string;
  privateBucket: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): {
  writeObject(args: {
    storageKey: string;
    visibility: MediaVisibility;
    mimeType: string;
    bytes: Buffer;
  }): Promise<{ url: string }>;
  readObject(args: {
    storageKey: string;
    visibility: MediaVisibility;
  }): Promise<{ bytes: Buffer; sizeBytes: number } | null>;
  deleteObject(args: {
    storageKey: string;
    visibility: MediaVisibility;
  }): Promise<void>;
} {
  const baseUrl = options.supabaseUrl.replace(/\/+$/, '');
  const fetchFn = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 20_000;

  return {
    async writeObject({ storageKey, visibility, mimeType, bytes }) {
      const bucket = visibility === 'PUBLIC' ? options.publicBucket : options.privateBucket;
      const bodyBytes = new Uint8Array(bytes.byteLength);
      bodyBytes.set(bytes);
      const res = await fetchFn(
        `${baseUrl}/storage/v1/object/${encodeURIComponent(bucket)}/${encodeStoragePathForWrite(storageKey)}`,
        {
          method: 'POST',
          headers: {
            apikey: options.serviceRoleKey,
            Authorization: `Bearer ${options.serviceRoleKey}`,
            'Content-Type': mimeType,
            'x-upsert': 'false',
          },
          body: bodyBytes,
          signal: AbortSignal.timeout(timeoutMs),
        }
      );

      if (!res.ok) {
        throw new Error(`Target storage write failed (${res.status}) for ${storageKey}.`);
      }

      const url =
        visibility === 'PUBLIC'
          ? `${baseUrl}/storage/v1/object/public/${encodeURIComponent(options.publicBucket)}/${encodeStoragePathForWrite(storageKey)}`
          : `${baseUrl}/storage/v1/object/authenticated/${encodeURIComponent(options.privateBucket)}/${encodeStoragePathForWrite(storageKey)}`;
      return { url };
    },

    async readObject({ storageKey, visibility }) {
      const bucket = visibility === 'PUBLIC' ? options.publicBucket : options.privateBucket;
      const res = await fetchFn(
        `${baseUrl}/storage/v1/object/authenticated/${encodeURIComponent(bucket)}/${encodeStoragePathForWrite(storageKey)}`,
        {
          method: 'GET',
          headers: {
            apikey: options.serviceRoleKey,
            Authorization: `Bearer ${options.serviceRoleKey}`,
          },
          signal: AbortSignal.timeout(timeoutMs),
        }
      );
      if (res.status === 404 || res.status === 400) return null;
      if (!res.ok) {
        throw new Error(`Target storage read failed (${res.status}) for ${storageKey}.`);
      }
      const bytes = Buffer.from(await res.arrayBuffer());
      return { bytes, sizeBytes: bytes.length };
    },

    async deleteObject({ storageKey, visibility }) {
      const bucket = visibility === 'PUBLIC' ? options.publicBucket : options.privateBucket;
      await fetchFn(
        `${baseUrl}/storage/v1/object/${encodeURIComponent(bucket)}/${encodeStoragePathForWrite(storageKey)}`,
        {
          method: 'DELETE',
          headers: {
            apikey: options.serviceRoleKey,
            Authorization: `Bearer ${options.serviceRoleKey}`,
          },
          signal: AbortSignal.timeout(timeoutMs),
        }
      );
    },
  };
}

async function sendBackupFailureAlert(
  webhookUrl: string | undefined,
  payload: Record<string, unknown>,
  fetchImpl: typeof fetch
): Promise<{ sent: boolean; error: string | null }> {
  if (!webhookUrl) return { sent: false, error: null };
  try {
    const res = await fetchImpl(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) {
      return { sent: false, error: `Alert webhook returned HTTP ${res.status}` };
    }
    return { sent: true, error: null };
  } catch (err) {
    return { sent: false, error: err instanceof Error ? err.message : 'Alert webhook failed' };
  }
}

async function readJsonFile<T>(filePath: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8')) as T;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

/**
 * R4-03 (3.1–3.4, T03A): Persistent backup cycle with:
 * - Exclusive lock file preventing overlapping runs
 * - Separate snapshots for active published revision and working draft when they differ
 * - Persistent run ledger + latest-verified pointer updated ONLY on complete runs
 * - Failure alert webhook on incomplete runs
 * - Safe retention pruning that NEVER retires the last `minCompleteToKeep` verified backups
 */
export async function runPersistentBackupCycle(input: {
  storeRootDir: string;
  activeRevision: RevisionRecord | null;
  draftRevision: RevisionRecord | null;
  allMedia: MediaAssetRecord[];
  sourceStorage: {
    readObjectForInspection(args: {
      storageKey: string;
      visibility: MediaVisibility;
    }): Promise<{ bytes: Buffer; sizeBytes: number } | null>;
  };
  retentionDays?: number;
  minCompleteToKeep?: number;
  alertWebhookUrl?: string;
  fetchImpl?: typeof fetch;
  now?: Date | (() => Date);
  leaseMs?: number;
  heartbeatIntervalMs?: number;
  skipAlertThreshold?: number;
  onBeforeFinalize?: (info: { ownerToken: string; cycleId: string; rootDir: string }) => Promise<void> | void;
}): Promise<PersistentBackupCycleResult> {
  const nowFn =
    typeof input.now === 'function'
      ? input.now
      : input.now instanceof Date
        ? () => input.now as Date
        : () => new Date();
  const startedAtDate = nowFn();
  const startedAt = startedAtDate.toISOString();
  const stamp = startedAt.replace(/[:.]/g, '-');
  const cycleId = `cycle-${stamp}-${crypto.randomUUID().slice(0, 6)}`;
  const rootDir = path.resolve(input.storeRootDir);
  const runsDir = path.join(rootDir, 'runs');
  const latestPath = path.join(rootDir, 'latest-verified.json');
  const lockStatePath = path.join(rootDir, 'lock-state.json');
  const fetchFn = input.fetchImpl ?? fetch;
  const leaseMs = input.leaseMs ?? DEFAULT_LOCK_LEASE_MS;
  const heartbeatMs = input.heartbeatIntervalMs ?? 0;

  await fs.mkdir(runsDir, { recursive: true });

  // R5-02: Lease-backed lock with owner token, expired takeover, and ambiguous legacy lock alert.
  const lockResult = await acquireBackupLock({
    rootDir,
    cycleId,
    purpose: 'backup',
    leaseMs,
    skipAlertThreshold: input.skipAlertThreshold,
    now: nowFn,
  });

  if (!lockResult.acquired) {
    let alertSent = false;
    let alertError: string | null = null;
    if (lockResult.shouldAlert) {
      const eventType =
        lockResult.reason === 'ambiguous_legacy_lock'
          ? 'backup.lock_ambiguous'
          : 'backup.repeated_skips';
      const alert = await sendBackupFailureAlert(
        input.alertWebhookUrl,
        {
          event: eventType,
          cycleId,
          startedAt,
          location: rootDir,
          reason: lockResult.reason,
          consecutiveSkips: lockResult.consecutiveSkips,
        },
        fetchFn
      );
      alertSent = alert.sent;
      alertError = alert.error;
    }
    return {
      status: 'skipped_locked',
      cycleId,
      startedAt,
      finishedAt: nowFn().toISOString(),
      records: [],
      alertSent,
      alertError,
      prunedRunIds: [],
      latestVerifiedRunIds: [],
      skipReason: lockResult.reason,
      consecutiveSkips: lockResult.consecutiveSkips,
    };
  }

  const ownerToken = lockResult.lock.ownerToken;
  let leaseLost = false;
  let heartbeatTimer: NodeJS.Timeout | null = null;
  if (heartbeatMs > 0) {
    heartbeatTimer = setInterval(() => {
      void renewBackupLock({ rootDir, ownerToken, leaseMs, now: nowFn }).then((ok) => {
        if (!ok) leaseLost = true;
      });
    }, heartbeatMs);
    heartbeatTimer.unref?.();
  }

  try {
    const targets: { role: 'active' | 'draft'; revision: RevisionRecord }[] = [];
    if (input.activeRevision) {
      targets.push({ role: 'active', revision: input.activeRevision });
    }
    if (
      input.draftRevision &&
      (!input.activeRevision || input.draftRevision.id !== input.activeRevision.id)
    ) {
      targets.push({ role: 'draft', revision: input.draftRevision });
    }

    const backupStore = createFilesystemBackupStore(rootDir);
    const records: PersistentBackupRecord[] = [];
    let allComplete = targets.length > 0;

    for (const target of targets) {
      const runId = `${stamp}-${target.role}-${crypto.randomUUID().slice(0, 6)}`;
      const snapshot = await createCloudBackupSnapshot({
        runId,
        revision: target.revision,
        allMedia: input.allMedia,
        sourceStorage: input.sourceStorage,
        backupStore,
      });

      const expectedUniqueAssets = new Set(snapshot.inventory.cloudAssets.map((a) => a.mediaId)).size;
      const record: PersistentBackupRecord = {
        runId,
        role: target.role,
        revisionId: target.revision.id,
        revisionNumber: target.revision.revisionNumber,
        status: snapshot.status,
        startedAt: snapshot.startedAt,
        finishedAt: snapshot.finishedAt,
        elapsedMs: snapshot.elapsedMs,
        expectedUniqueAssets,
        copiedUniqueAssets: snapshot.counts.uniqueAssetsCopied,
        totalReferences: snapshot.counts.totalReferences,
        failedKeys: [
          ...snapshot.failures.map((f) => f.storageKey),
          ...snapshot.inventory.missingMediaIds.map((m) => `media:${m.mediaId}`),
        ],
        snapshotKey: `snapshots/${runId}.json`,
        location: rootDir,
      };
      records.push(record);
      await fs.writeFile(path.join(runsDir, `${runId}.json`), JSON.stringify(record, null, 2), 'utf8');
      if (snapshot.status !== 'complete') {
        allComplete = false;
      }
    }

    const existingLatest =
      (await readJsonFile<{ updatedAt: string; runIds: string[]; cycleId: string }>(latestPath)) ?? {
        updatedAt: '',
        runIds: [],
        cycleId: '',
      };

    let alertSent = false;
    let alertError: string | null = null;
    const prunedRunIds: string[] = [];
    let latestVerifiedRunIds = existingLatest.runIds;

    if (input.onBeforeFinalize) {
      await input.onBeforeFinalize({ ownerToken, cycleId, rootDir });
    }

    // R5-02 (03): Reject final manifest publication if this owner lost its lease!
    const stillOwned = !leaseLost && (await verifyBackupLockOwnership(rootDir, ownerToken));
    if (!stillOwned) {
      const alert = await sendBackupFailureAlert(
        input.alertWebhookUrl,
        {
          event: 'backup.lease_lost',
          cycleId,
          startedAt,
          location: rootDir,
          previousVerifiedRunIds: existingLatest.runIds,
        },
        fetchFn
      );
      return {
        status: 'lease_lost',
        cycleId,
        startedAt,
        finishedAt: nowFn().toISOString(),
        records,
        alertSent: alert.sent,
        alertError: alert.error,
        prunedRunIds: [],
        latestVerifiedRunIds: existingLatest.runIds,
        recoveredFromOwnerToken: lockResult.recoveredFromOwnerToken,
      };
    }

    if (!allComplete) {
      // 3.4: Keep previous verified backup intact and emit operator alert!
      const alert = await sendBackupFailureAlert(
        input.alertWebhookUrl,
        {
          event: 'backup.incomplete',
          cycleId,
          startedAt,
          location: rootDir,
          failedRuns: records.filter((r) => r.status !== 'complete'),
          previousVerifiedRunIds: existingLatest.runIds,
        },
        fetchFn
      );
      alertSent = alert.sent;
      alertError = alert.error;
    } else {
      latestVerifiedRunIds = records.map((r) => r.runId);
      const finishedIso = nowFn().toISOString();
      await atomicWriteJson(latestPath, {
        updatedAt: finishedIso,
        cycleId,
        runIds: latestVerifiedRunIds,
      });
      const currentLockState = await readLockState(rootDir);
      await atomicWriteJson(lockStatePath, {
        ...currentLockState,
        lastVerifiedAt: finishedIso,
      });

      // Safe retention pruning ONLY after a complete verified cycle (3.4).
      const retentionDays = input.retentionDays ?? 30;
      const minCompleteToKeep = Math.max(1, input.minCompleteToKeep ?? 3);
      const cutoffMs = nowFn().getTime() - retentionDays * 24 * 60 * 60 * 1000;
      const protectedSet = new Set(latestVerifiedRunIds);

      const entryNames = (await fs.readdir(runsDir)).filter((n) => n.endsWith('.json'));
      const allRecords: PersistentBackupRecord[] = [];
      for (const name of entryNames) {
        const rec = await readJsonFile<PersistentBackupRecord>(path.join(runsDir, name));
        if (rec) allRecords.push(rec);
      }

      const completeDesc = allRecords
        .filter((r) => r.status === 'complete')
        .sort((a, b) => Date.parse(b.finishedAt) - Date.parse(a.finishedAt));
      for (const keep of completeDesc.slice(0, minCompleteToKeep)) {
        protectedSet.add(keep.runId);
      }

      for (const rec of completeDesc) {
        if (protectedSet.has(rec.runId)) continue;
        if (Date.parse(rec.finishedAt) < cutoffMs) {
          await fs.rm(path.join(rootDir, rec.snapshotKey), { force: true });
          await fs.rm(path.join(runsDir, `${rec.runId}.json`), { force: true });
          prunedRunIds.push(rec.runId);
        }
      }
    }

    return {
      status: allComplete ? 'complete' : 'incomplete',
      cycleId,
      startedAt,
      finishedAt: nowFn().toISOString(),
      records,
      alertSent,
      alertError,
      prunedRunIds,
      latestVerifiedRunIds,
      recoveredFromOwnerToken: lockResult.recoveredFromOwnerToken,
    };
  } finally {
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    await releaseBackupLock({ rootDir, ownerToken, now: nowFn }).catch(() => undefined);
  }
}
