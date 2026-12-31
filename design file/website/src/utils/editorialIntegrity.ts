import type { CmsState } from '../data/cmsStore';

export const REQUIRED_COLLECTIONS = [
  'services',
  'projects',
  'pipeline',
  'team',
  'testimonials',
  'faqs',
  'advisorKb',
] as const;

export type CollectionName = (typeof REQUIRED_COLLECTIONS)[number];

/**
 * NEW-02: Per-tab monotonic edit counter.
 * Ensures a delayed save response NEVER clears dirty state if a newer edit occurred mid-flight.
 */
export class TabEditTracker {
  private readonly versions = new Map<CollectionName, number>();
  private readonly dirty = new Set<CollectionName>();

  markEdited(tab: CollectionName): number {
    const next = (this.versions.get(tab) ?? 0) + 1;
    this.versions.set(tab, next);
    this.dirty.add(tab);
    return next;
  }

  getVersion(tab: CollectionName): number {
    return this.versions.get(tab) ?? 0;
  }

  isDirty(tab: CollectionName): boolean {
    return this.dirty.has(tab);
  }

  dirtyCount(): number {
    return this.dirty.size;
  }

  dirtyTabs(): CollectionName[] {
    return Array.from(this.dirty);
  }

  /**
   * Clears dirty flag ONLY if no newer edit occurred since `submittedVersion` was captured.
   * Returns true if cleared, false if newer edits remain unsaved.
   */
  markSaveSucceeded(tab: CollectionName, submittedVersion: number): boolean {
    if (this.getVersion(tab) === submittedVersion) {
      this.dirty.delete(tab);
      return true;
    }
    return false;
  }

  resetAll(): void {
    this.versions.clear();
    this.dirty.clear();
  }
}

export type GenericItem = { id: string } & Record<string, unknown>;

export interface FieldConflict {
  kind: 'field';
  id: string;
  field: string;
  baseValue: unknown;
  localValue: unknown;
  serverValue: unknown;
}

export interface DeleteVsEditConflict {
  kind: 'delete_vs_edit';
  id: string;
  deletedBy: 'local' | 'server';
  survivingItem: GenericItem;
  baseItem: GenericItem;
}

export type MergeConflict = FieldConflict | DeleteVsEditConflict;

export interface ThreeWayMergeResult {
  merged: GenericItem[];
  conflicts: MergeConflict[];
  autoMergedCount: number;
}

function stableEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * NEW-03: 3-way merge by stable record ID.
 * - Independent field or record edits from both editors survive automatically.
 * - Identical edits are accepted once.
 * - Competing same-field changes and delete-vs-edit emit explicit conflict entries.
 */
export function threeWayMergeCollection(
  baseItems: GenericItem[],
  localItems: GenericItem[],
  serverItems: GenericItem[]
): ThreeWayMergeResult {
  const baseById = new Map(baseItems.map((it) => [it.id, it]));
  const localById = new Map(localItems.map((it) => [it.id, it]));
  const serverById = new Map(serverItems.map((it) => [it.id, it]));

  const orderedIds: string[] = [];
  const seen = new Set<string>();
  for (const list of [serverItems, localItems, baseItems]) {
    for (const item of list) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        orderedIds.push(item.id);
      }
    }
  }

  const merged: GenericItem[] = [];
  const conflicts: MergeConflict[] = [];
  let autoMergedCount = 0;

  for (const id of orderedIds) {
    const base = baseById.get(id);
    const local = localById.get(id);
    const server = serverById.get(id);

    // Addition(s)
    if (!base) {
      if (local && server) {
        if (stableEqual(local, server)) {
          merged.push(structuredClone(server));
        } else {
          // Both added same ID with different payloads -> field merge with empty base
          const item: GenericItem = { id };
          const keys = new Set([...Object.keys(local), ...Object.keys(server)]);
          for (const key of keys) {
            if (key === 'id') continue;
            if (stableEqual(local[key], server[key])) {
              if (server[key] !== undefined) item[key] = structuredClone(server[key]);
            } else {
              conflicts.push({ kind: 'field', id, field: key, baseValue: undefined, localValue: local[key], serverValue: server[key] });
              item[key] = structuredClone(server[key]);
            }
          }
          merged.push(item);
        }
      } else if (server) {
        merged.push(structuredClone(server));
        autoMergedCount += 1;
      } else if (local) {
        merged.push(structuredClone(local));
        autoMergedCount += 1;
      }
      continue;
    }

    // Deletions
    if (!local && !server) continue;
    if (!local && server) {
      if (stableEqual(base, server)) {
        // Local deleted an untouched server item -> honor delete
        autoMergedCount += 1;
        continue;
      }
      conflicts.push({ kind: 'delete_vs_edit', id, deletedBy: 'local', survivingItem: structuredClone(server), baseItem: structuredClone(base) });
      merged.push(structuredClone(server));
      continue;
    }
    if (local && !server) {
      if (stableEqual(base, local)) {
        // Server deleted an untouched local item -> honor delete
        autoMergedCount += 1;
        continue;
      }
      conflicts.push({ kind: 'delete_vs_edit', id, deletedBy: 'server', survivingItem: structuredClone(local), baseItem: structuredClone(base) });
      merged.push(structuredClone(local));
      continue;
    }

    // All three exist -> field-by-field merge
    const mergedItem: GenericItem = { id };
    const fields = new Set([
      ...Object.keys(base),
      ...Object.keys(local!),
      ...Object.keys(server!),
    ]);
    for (const field of fields) {
      if (field === 'id') continue;
      const bVal = base[field];
      const lVal = local![field];
      const sVal = server![field];
      const localChanged = !stableEqual(bVal, lVal);
      const serverChanged = !stableEqual(bVal, sVal);

      if (!localChanged && !serverChanged) {
        if (bVal !== undefined) mergedItem[field] = structuredClone(bVal);
      } else if (localChanged && !serverChanged) {
        if (lVal !== undefined) mergedItem[field] = structuredClone(lVal);
        autoMergedCount += 1;
      } else if (!localChanged && serverChanged) {
        if (sVal !== undefined) mergedItem[field] = structuredClone(sVal);
        autoMergedCount += 1;
      } else if (stableEqual(lVal, sVal)) {
        if (sVal !== undefined) mergedItem[field] = structuredClone(sVal);
      } else {
        conflicts.push({ kind: 'field', id, field, baseValue: bVal, localValue: lVal, serverValue: sVal });
        mergedItem[field] = structuredClone(local![field]);
      }
    }
    merged.push(mergedItem);
  }

  return { merged, conflicts, autoMergedCount };
}

export interface DecodedArchivePhoto {
  key: string;
  ownerCollection: 'team' | 'projects';
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  bytes: Uint8Array;
}

export interface ArchiveDiffSummary {
  format: 'v2' | 'legacy';
  counts: Record<CollectionName, number>;
  photosCount: number;
  addedIds: string[];
  changedIds: string[];
  removedIds: string[];
}

export type ParseArchiveResult =
  | {
      ok: true;
      format: 'v2' | 'legacy';
      content: CmsState;
      photos: DecodedArchivePhoto[];
      diff: ArchiveDiffSummary;
    }
  | {
      ok: false;
      error: string;
      details: string[];
    };

function decodeBase64(b64: string): Uint8Array | null {
  try {
    const clean = b64.trim();
    if (!clean) return null;
    const bin = atob(clean);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function validateUniqueIds(items: unknown[], col: string): string | null {
  const seen = new Set<string>();
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i] as Record<string, unknown> | null;
    if (!item || typeof item !== 'object') return `${col}[${i}] is not an object.`;
    if (typeof item.id !== 'string' || !item.id.trim()) {
      return `${col}[${i}] is missing a stable "id".`;
    }
    if (seen.has(item.id)) {
      return `Duplicate ID "${item.id}" in ${col}.`;
    }
    seen.add(item.id);
  }
  return null;
}

/**
 * NEW-01: Explicit archive format detection & integrity validation.
 * - Supports v2 backup archives (`schemaVersion: 2`, nested `content`, `photos` with SHA-256).
 * - Supports legacy flat JSON (all 7 collections at root, no unknown schemaVersion).
 * - Rejects incomplete archives, unknown versions, duplicate IDs, and corrupted photo bytes.
 * - NEVER substitutes bundled defaults for missing sections.
 */
export async function parseAndValidateImportArchive(
  rawText: string,
  currentState: CmsState
): Promise<ParseArchiveResult> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, error: 'Invalid JSON file.', details: ['Could not parse file contents as JSON.'] };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'Invalid archive structure.', details: ['Root value must be a JSON object.'] };
  }

  const root = parsed as Record<string, unknown>;
  let format: 'v2' | 'legacy';
  let contentObj: Record<string, unknown>;
  let rawPhotos: unknown[] = [];

  if ('schemaVersion' in root) {
    if (root.schemaVersion !== 2) {
      return {
        ok: false,
        error: `Unsupported archive schemaVersion (${String(root.schemaVersion)}).`,
        details: ['Only schemaVersion 2 or legacy flat JSON backups are supported.'],
      };
    }
    if (root.status === 'incomplete') {
      return {
        ok: false,
        error: 'Archive is marked incomplete.',
        details: Array.isArray(root.unreadableKeys)
          ? root.unreadableKeys.map((k) => `Unreadable photo: ${String(k)}`)
          : ['One or more files could not be exported.'],
      };
    }
    if (!root.content || typeof root.content !== 'object' || Array.isArray(root.content)) {
      return {
        ok: false,
        error: 'Version 2 archive is missing nested "content".',
        details: ['Expected collections under root.content.'],
      };
    }
    format = 'v2';
    contentObj = root.content as Record<string, unknown>;
    rawPhotos = Array.isArray(root.photos) ? root.photos : [];
  } else {
    format = 'legacy';
    contentObj = root;
  }

  const details: string[] = [];
  for (const col of REQUIRED_COLLECTIONS) {
    if (!Array.isArray(contentObj[col])) {
      details.push(`Missing or invalid collection "${col}".`);
      continue;
    }
    const idErr = validateUniqueIds(contentObj[col] as unknown[], col);
    if (idErr) details.push(idErr);
  }

  const photos: DecodedArchivePhoto[] = [];
  if (format === 'v2') {
    for (let i = 0; i < rawPhotos.length; i += 1) {
      const p = rawPhotos[i] as Record<string, unknown> | null;
      if (!p || typeof p !== 'object') {
        details.push(`photos[${i}] is invalid.`);
        continue;
      }
      const key = typeof p.key === 'string' ? p.key : `photos[${i}]`;
      const b64 = typeof p.dataBase64 === 'string' ? p.dataBase64 : '';
      const expectedSha = typeof p.sha256 === 'string' ? p.sha256.toLowerCase() : '';
      const expectedSize = typeof p.sizeBytes === 'number' ? p.sizeBytes : -1;
      const mimeType = typeof p.mimeType === 'string' ? p.mimeType : '';

      const bytes = decodeBase64(b64);
      if (!bytes) {
        details.push(`Photo "${key}": invalid or missing base64 data.`);
        continue;
      }
      if (expectedSize >= 0 && bytes.length !== expectedSize) {
        details.push(`Photo "${key}": byte count mismatch (expected ${expectedSize}, got ${bytes.length}).`);
        continue;
      }
      if (expectedSha) {
        const actualSha = await computeSha256Hex(bytes);
        if (actualSha !== expectedSha) {
          details.push(`Photo "${key}": SHA-256 checksum mismatch.`);
          continue;
        }
      }
      photos.push({
        key,
        ownerCollection: p.ownerCollection === 'projects' ? 'projects' : 'team',
        mimeType,
        sizeBytes: bytes.length,
        sha256: expectedSha,
        bytes,
      });
    }
  }

  if (details.length > 0) {
    return {
      ok: false,
      error: 'Archive validation failed. Previous draft left unchanged.',
      details,
    };
  }

  const nextContent: CmsState = {
    services: contentObj.services as CmsState['services'],
    projects: contentObj.projects as CmsState['projects'],
    pipeline: contentObj.pipeline as CmsState['pipeline'],
    team: contentObj.team as CmsState['team'],
    testimonials: contentObj.testimonials as CmsState['testimonials'],
    faqs: contentObj.faqs as CmsState['faqs'],
    advisorKb: contentObj.advisorKb as CmsState['advisorKb'],
    updatedAt: typeof contentObj.updatedAt === 'string' ? contentObj.updatedAt : new Date().toISOString(),
  };

  const addedIds: string[] = [];
  const changedIds: string[] = [];
  const removedIds: string[] = [];
  const counts = {} as Record<CollectionName, number>;

  for (const col of REQUIRED_COLLECTIONS) {
    counts[col] = nextContent[col].length;
    const prevById = new Map((currentState[col] as unknown as GenericItem[]).map((it) => [it.id, it]));
    const nextById = new Map((nextContent[col] as unknown as GenericItem[]).map((it) => [it.id, it]));
    for (const [id, item] of nextById.entries()) {
      const prev = prevById.get(id);
      if (!prev) addedIds.push(`${col}:${id}`);
      else if (!stableEqual(prev, item)) changedIds.push(`${col}:${id}`);
    }
    for (const id of prevById.keys()) {
      if (!nextById.has(id)) removedIds.push(`${col}:${id}`);
    }
  }

  return {
    ok: true,
    format,
    content: nextContent,
    photos,
    diff: { format, counts, photosCount: photos.length, addedIds, changedIds, removedIds },
  };
}
