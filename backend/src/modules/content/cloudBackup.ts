import type { MediaAssetRecord, RevisionRecord } from './types.js';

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
