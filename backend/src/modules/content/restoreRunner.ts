import crypto from 'node:crypto';
import path from 'node:path';
import {
  restoreCloudBackupWithoutSource,
  type BackupObjectStore,
  type CloudBackupSnapshot,
} from './cloudBackup.js';
import type { SiteContent } from './schema.js';
import type { MediaAssetRecord, MediaVisibility, RevisionRecord, SitePointerState } from './types.js';

export interface RestoreContentStore {
  getWorkingDraft(siteKey: string): Promise<{ pointer: SitePointerState | null; revision: RevisionRecord | null }>;
  createPendingMedia(input: {
    visibility: MediaVisibility;
    storageKey: string;
    mimeType: string;
    expectedSizeBytes: number;
    uploadedById: string;
  }): Promise<MediaAssetRecord>;
  updateMediaStatus(input: {
    id: string;
    status: 'PENDING' | 'READY' | 'QUARANTINED' | 'RETIRED';
    actualSizeBytes?: number;
    sha256?: string;
    mimeType?: string;
  }): Promise<MediaAssetRecord | null>;
  importDraftRevision(input: {
    siteKey: string;
    content: SiteContent;
    baseRevisionId: string | null;
    authorId: string;
    requestId: string;
    changeSummary?: string;
  }): Promise<{ conflict: true; currentRevisionId: string | null } | { conflict: false; revision: RevisionRecord }>;
}

export interface RestoreTargetStorage {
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
}

export interface QuarantineFailure {
  mediaId: string;
  reason: string;
}

export type ExecuteRestoreResult =
  | {
      ok: true;
      runId: string;
      startingDraftRevisionId: string | null;
      createdDraftRevisionId: string;
      createdDraftRevisionNumber: number;
      uniqueAssetsRestored: number;
      referencesRewritten: number;
      createdMediaIds: string[];
      elapsedMs: number;
      publishedPointerUntouched: true;
    }
  | {
      ok: false;
      reason: 'media_restore_failed' | 'draft_conflict';
      runId: string;
      startingDraftRevisionId: string | null;
      currentRevisionId: string | null;
      createdMediaIds: string[];
      quarantinedMediaIds: string[];
      quarantineFailures: QuarantineFailure[];
      runOwnedStorageKeys: string[];
      failures: { mediaId: string; storageKey: string; reason: string }[];
      elapsedMs: number;
      publishedPointerUntouched: true;
    };

/**
 * R7-03: Captures the target working draft revision ID (including null for an empty site)
 * BEFORE any media record or upload begins, and passes that exact baseRevisionId into
 * importDraftRevision(). On conflict, preserves the newer draft and published pointer,
 * quarantines only run-owned unreferenced media created by this run, and NEVER auto-retries.
 */
export async function executeRestoreWithCapturedBase(input: {
  runId: string;
  snapshot: CloudBackupSnapshot;
  backupStore: BackupObjectStore;
  contentStore: RestoreContentStore;
  targetStorage: RestoreTargetStorage;
  authorId: string;
}): Promise<ExecuteRestoreResult> {
  const startMs = Date.now();
  const siteKey = input.snapshot.revision.siteKey;

  // R7-03 (02): Capture starting draft revision ID (or null) BEFORE creating any media rows or uploads!
  const startingWorking = await input.contentStore.getWorkingDraft(siteKey);
  const startingDraftRevisionId = startingWorking.revision?.id ?? null;

  const createdMediaIds: string[] = [];
  const runOwnedStorageKeys: string[] = [];
  // R8-02: Track confirmed quarantines and failed quarantine updates per restore attempt.
  const confirmedQuarantined = new Set<string>();
  const quarantineFailures = new Map<string, QuarantineFailure>();

  const quarantineMedia = async (mediaId: string): Promise<void> => {
    try {
      const updated = await input.contentStore.updateMediaStatus({
        id: mediaId,
        status: 'QUARANTINED',
      });
      if (!updated) {
        if (!confirmedQuarantined.has(mediaId)) {
          quarantineFailures.set(mediaId, { mediaId, reason: 'media_not_found' });
        }
        return;
      }
      if (updated.id !== mediaId || updated.status !== 'QUARANTINED') {
        if (!confirmedQuarantined.has(mediaId)) {
          quarantineFailures.set(mediaId, {
            mediaId,
            reason: `unexpected_status:${updated.id}:${updated.status}`,
          });
        }
        return;
      }
      confirmedQuarantined.add(mediaId);
      quarantineFailures.delete(mediaId);
    } catch (err) {
      if (!confirmedQuarantined.has(mediaId)) {
        quarantineFailures.set(mediaId, {
          mediaId,
          reason: err instanceof Error ? err.message : 'quarantine_update_failed',
        });
      }
    }
  };

  const restoreReport = await restoreCloudBackupWithoutSource({
    snapshot: input.snapshot,
    backupStore: input.backupStore,
    targetStorage: input.targetStorage,
    createMediaRecord: async (asset) => {
      const storageKey = `restored/${input.runId}/${asset.visibility.toLowerCase()}/${crypto.randomUUID()}-${path.basename(asset.storageKey)}`;
      const created = await input.contentStore.createPendingMedia({
        visibility: asset.visibility,
        storageKey,
        mimeType: asset.mimeType,
        expectedSizeBytes: asset.sizeBytes,
        uploadedById: input.authorId,
      });
      createdMediaIds.push(created.id);
      runOwnedStorageKeys.push(created.storageKey);
      return {
        mediaId: created.id,
        storageKey: created.storageKey,
        visibility: created.visibility,
      };
    },
    markMediaReady: async ({ mediaId, sizeBytes, sha256, mimeType }) => {
      await input.contentStore.updateMediaStatus({
        id: mediaId,
        status: 'READY',
        actualSizeBytes: sizeBytes,
        sha256,
        mimeType,
      });
    },
    markMediaFailed: async ({ mediaId }) => {
      await quarantineMedia(mediaId);
    },
  });

  if (!restoreReport.ok || !restoreReport.content) {
    return {
      ok: false,
      reason: 'media_restore_failed',
      runId: input.runId,
      startingDraftRevisionId,
      currentRevisionId: null,
      createdMediaIds,
      quarantinedMediaIds: Array.from(confirmedQuarantined),
      quarantineFailures: Array.from(quarantineFailures.values()),
      runOwnedStorageKeys,
      failures: restoreReport.failures,
      elapsedMs: Date.now() - startMs,
      publishedPointerUntouched: true,
    };
  }

  // Pass the ORIGINAL captured startingDraftRevisionId (NEVER re-read getWorkingDraft after upload!).
  const imported = await input.contentStore.importDraftRevision({
    siteKey,
    content: restoreReport.content,
    baseRevisionId: startingDraftRevisionId,
    authorId: input.authorId,
    requestId: `restore-${input.runId}`,
    changeSummary: `Recovered from backup run ${input.runId} (rev-${input.snapshot.revision.revisionNumber})`,
  });

  if (imported.conflict) {
    // R7-03 (03) + R8-02: Quarantine ONLY unreferenced run-owned media records created by this interrupted restore.
    for (const id of createdMediaIds) {
      await quarantineMedia(id);
    }

    return {
      ok: false,
      reason: 'draft_conflict',
      runId: input.runId,
      startingDraftRevisionId,
      currentRevisionId: imported.currentRevisionId,
      createdMediaIds,
      quarantinedMediaIds: Array.from(confirmedQuarantined),
      quarantineFailures: Array.from(quarantineFailures.values()),
      runOwnedStorageKeys,
      failures: [],
      elapsedMs: Date.now() - startMs,
      publishedPointerUntouched: true,
    };
  }

  return {
    ok: true,
    runId: input.runId,
    startingDraftRevisionId,
    createdDraftRevisionId: imported.revision.id,
    createdDraftRevisionNumber: imported.revision.revisionNumber,
    uniqueAssetsRestored: restoreReport.uniqueAssetsRestored,
    referencesRewritten: restoreReport.referencesRewritten,
    createdMediaIds,
    elapsedMs: Date.now() - startMs,
    publishedPointerUntouched: true,
  };
}
