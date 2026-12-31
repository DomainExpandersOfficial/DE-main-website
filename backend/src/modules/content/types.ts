import type { CollectionKey, SiteContent } from './schema.js';

export type RevisionStatus = 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
export type MediaVisibility = 'PUBLIC' | 'PRIVATE';
export type MediaStatus = 'PENDING' | 'READY' | 'QUARANTINED' | 'RETIRED';

export interface RevisionRecord {
  id: string;
  siteKey: string;
  revisionNumber: number;
  parentRevisionId: string | null;
  status: RevisionStatus;
  content: SiteContent;
  changeSummary: string | null;
  authorId: string;
  approvedById: string | null;
  approvedAt: Date | null;
  createdAt: Date;
}

export interface SitePointerState {
  siteKey: string;
  activeRevisionId: string | null;
  draftRevisionId: string | null;
  updatedAt: Date;
}

export interface MediaAssetRecord {
  id: string;
  visibility: MediaVisibility;
  status: MediaStatus;
  storageKey: string;
  mimeType: string;
  expectedSizeBytes: number;
  actualSizeBytes: number | null;
  width: number | null;
  height: number | null;
  sha256: string | null;
  ownerType: string | null;
  ownerId: string | null;
  uploadedById: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface PresignedUploadTarget {
  uploadUrl: string;
  method: 'PUT';
  headers: Record<string, string>;
  expiresAt: Date;
}

/**
 * Provider-agnostic object store interface for S3 or Cloudflare R2.
 */
export interface MediaStorageAdapter {
  createPresignedUpload(input: {
    storageKey: string;
    visibility: MediaVisibility;
    mimeType: string;
    sizeBytes: number;
  }): Promise<PresignedUploadTarget>;
  readObjectForInspection(input: {
    storageKey: string;
    visibility: MediaVisibility;
  }): Promise<{ bytes: Buffer; sizeBytes: number } | null>;
  getPublicUrl(storageKey: string): string;
  createSignedReadUrl(input: {
    storageKey: string;
    visibility: MediaVisibility;
    ttlSeconds: number;
  }): Promise<{ url: string; expiresAt: Date }>;
}

export type SaveConflictResult = {
  conflict: true;
  currentRevisionId: string | null;
  currentItem: unknown;
};

export type SaveSuccessResult = {
  conflict: false;
  revision: RevisionRecord;
};

export interface ContentStore {
  getPointer(siteKey: string): Promise<SitePointerState | null>;
  getRevisionById(id: string): Promise<RevisionRecord | null>;
  listRevisions(siteKey: string, limit: number): Promise<RevisionRecord[]>;
  getActivePublished(siteKey: string): Promise<RevisionRecord | null>;
  getWorkingDraft(siteKey: string): Promise<{ pointer: SitePointerState | null; revision: RevisionRecord | null }>;
  seedInitialRevision(input: {
    siteKey: string;
    content: SiteContent;
    authorId: string;
    publishImmediately: boolean;
    changeSummary: string;
  }): Promise<RevisionRecord>;
  saveDraftItem(input: {
    siteKey: string;
    collection: CollectionKey;
    itemId: string;
    item: { id: string } & Record<string, unknown>;
    baseRevisionId: string | null;
    authorId: string;
    changeSummary?: string;
  }): Promise<SaveConflictResult | SaveSuccessResult>;
  replaceDraftCollection(input: {
    siteKey: string;
    collection: CollectionKey;
    items: ({ id: string } & Record<string, unknown>)[];
    baseRevisionId: string | null;
    authorId: string;
    changeSummary?: string;
  }): Promise<SaveConflictResult | SaveSuccessResult>;
  importDraftRevision(input: {
    siteKey: string;
    content: SiteContent;
    baseRevisionId: string | null;
    authorId: string;
    requestId: string;
    changeSummary?: string;
  }): Promise<SaveConflictResult | SaveSuccessResult>;
  publishRevision(input: {
    siteKey: string;
    revisionId: string;
    approverId: string;
    requestId: string;
    enqueueCacheRefresh?: boolean;
  }): Promise<RevisionRecord | null>;
  restoreRevision(input: {
    siteKey: string;
    revisionId: string;
    approverId: string;
    requestId: string;
    enqueueCacheRefresh?: boolean;
  }): Promise<RevisionRecord | null>;
  createPendingMedia(input: {
    visibility: MediaVisibility;
    storageKey: string;
    mimeType: string;
    expectedSizeBytes: number;
    ownerType?: string;
    ownerId?: string;
    uploadedById: string;
  }): Promise<MediaAssetRecord>;
  findMediaById(id: string): Promise<MediaAssetRecord | null>;
  updateMediaStatus(input: {
    id: string;
    status: MediaStatus;
    actualSizeBytes?: number;
    width?: number | null;
    height?: number | null;
    sha256?: string;
    mimeType?: string;
  }): Promise<MediaAssetRecord | null>;
  listAllMedia(): Promise<MediaAssetRecord[]>;
  listAllReferencedMediaIds(siteKey: string): Promise<Set<string>>;
}
