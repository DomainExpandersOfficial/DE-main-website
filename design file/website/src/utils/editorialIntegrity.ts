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
  collection?: CollectionName;
  id: string;
  field: string;
  baseValue: unknown;
  localValue: unknown;
  serverValue: unknown;
}

export interface DeleteVsEditConflict {
  kind: 'delete_vs_edit';
  collection?: CollectionName;
  id: string;
  deletedBy: 'local' | 'server';
  survivingItem: GenericItem;
  baseItem: GenericItem;
}

export interface OrderConflict {
  kind: 'order';
  collection?: CollectionName;
  id: '__order__';
  baseOrder: string[];
  localOrder: string[];
  serverOrder: string[];
}

export type MergeConflict = FieldConflict | DeleteVsEditConflict | OrderConflict;

export interface ThreeWayMergeResult {
  merged: GenericItem[];
  conflicts: MergeConflict[];
  autoMergedCount: number;
}

export function conflictKey(c: MergeConflict): string {
  const col = c.collection ?? '';
  if (c.kind === 'order') return `${col}:__order__:order`;
  if (c.kind === 'delete_vs_edit') return `${col}:${c.id}:__delete__`;
  return `${col}:${c.id}:${c.field}`;
}

export interface TabBaselineEntry {
  items: GenericItem[];
  revisionId: string | null;
  editVersion: number;
}

export interface CollectionReconcilePlan {
  collection: CollectionName;
  kind: 'clean_refresh' | 'auto_merge' | 'conflict' | 'ambiguous_ids';
  localEditVersionAtMerge: number;
  merged: GenericItem[];
  serverItems: GenericItem[];
  conflicts: MergeConflict[];
  autoMergedCount: number;
  error?: string;
}

export interface MultiCollectionReconcileResult {
  ok: boolean;
  serverRevisionId: string | null;
  plans: CollectionReconcilePlan[];
  allConflicts: MergeConflict[];
  totalAutoMerged: number;
  ambiguousCollections: { collection: CollectionName; reason: string }[];
}

function stableEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * NEW-03 / R3-01: 3-way merge by stable record ID.
 * - Independent field or record edits from both editors survive automatically.
 * - Identical edits are accepted once.
 * - Competing same-field changes, delete-vs-edit, and incompatible list ordering
 *   emit explicit conflict entries requiring a deliberate choice.
 */
export function threeWayMergeCollection(
  baseItems: GenericItem[],
  localItems: GenericItem[],
  serverItems: GenericItem[]
): ThreeWayMergeResult {
  const baseById = new Map(baseItems.map((it) => [it.id, it]));
  const localById = new Map(localItems.map((it) => [it.id, it]));
  const serverById = new Map(serverItems.map((it) => [it.id, it]));

  // Detect incompatible reordering of records shared across base, local, and server (1E).
  const sharedIds = new Set(
    baseItems
      .map((it) => it.id)
      .filter((id) => localById.has(id) && serverById.has(id))
  );
  const baseOrder = baseItems.map((it) => it.id).filter((id) => sharedIds.has(id));
  const localOrder = localItems.map((it) => it.id).filter((id) => sharedIds.has(id));
  const serverOrder = serverItems.map((it) => it.id).filter((id) => sharedIds.has(id));
  const localReordered = !stableEqual(baseOrder, localOrder);
  const serverReordered = !stableEqual(baseOrder, serverOrder);

  const primaryList = localReordered && !serverReordered ? localItems : serverItems;
  const secondaryLists =
    primaryList === localItems ? [serverItems, baseItems] : [localItems, baseItems];

  const orderedIds: string[] = [];
  const seen = new Set<string>();
  for (const list of [primaryList, ...secondaryLists]) {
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

  if (localReordered && serverReordered && !stableEqual(localOrder, serverOrder)) {
    conflicts.push({
      kind: 'order',
      id: '__order__',
      baseOrder,
      localOrder,
      serverOrder,
    });
  } else if (localReordered && !serverReordered) {
    autoMergedCount += 1;
  } else if (!localReordered && serverReordered) {
    autoMergedCount += 1;
  }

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

function applyPreferredOrder(items: GenericItem[], preferredOrder: string[]): GenericItem[] {
  const byId = new Map(items.map((it) => [it.id, it]));
  const ordered: GenericItem[] = [];
  const placed = new Set<string>();
  for (const id of preferredOrder) {
    const hit = byId.get(id);
    if (hit && !placed.has(id)) {
      ordered.push(hit);
      placed.add(id);
    }
  }
  for (const item of items) {
    if (!placed.has(item.id)) ordered.push(item);
  }
  return ordered;
}

/**
 * R3-01 (1E, 1F): Single shared reconciliation applier for both auto-merge and explicit user choices.
 */
export function applyReconciliationDecisions(
  plan: CollectionReconcilePlan,
  choices: ReadonlyMap<string, string>
): GenericItem[] {
  let nextList = structuredClone(plan.merged);
  let chosenOrder: string[] | null = null;

  for (const c of plan.conflicts) {
    const choice = choices.get(conflictKey(c));
    if (c.kind === 'order') {
      chosenOrder = choice === 'server' ? c.serverOrder : c.localOrder;
      continue;
    }
    const pos = nextList.findIndex((it) => it.id === c.id);
    if (c.kind === 'delete_vs_edit') {
      if (choice === 'delete' && pos >= 0) nextList.splice(pos, 1);
      if (choice === 'keep' && pos < 0) nextList.push(structuredClone(c.survivingItem));
      continue;
    }
    if (pos >= 0) {
      nextList[pos][c.field] = structuredClone(choice === 'server' ? c.serverValue : c.localValue);
    }
  }

  if (chosenOrder) {
    nextList = applyPreferredOrder(nextList, chosenOrder);
  }
  return nextList;
}

/**
 * R3-01 (1C, 1D, 1F): Reconciles EVERY collection before advancing the shared draft revision pointer.
 * - Clean collections refresh to the latest server copy.
 * - Every dirty collection runs 3-way merge using its own cloned baseline, local state, and server state.
 * - Ambiguous/duplicate IDs block auto-advance and surface explicit manual-resolution errors.
 */
export function reconcileAllCollections(
  baselines: ReadonlyMap<CollectionName, TabBaselineEntry>,
  localState: Record<CollectionName, GenericItem[]>,
  serverState: Record<CollectionName, GenericItem[]>,
  dirtyTabs: ReadonlySet<CollectionName>,
  tracker: TabEditTracker,
  serverRevisionId: string | null
): MultiCollectionReconcileResult {
  const plans: CollectionReconcilePlan[] = [];
  const allConflicts: MergeConflict[] = [];
  const ambiguousCollections: { collection: CollectionName; reason: string }[] = [];
  let totalAutoMerged = 0;

  for (const col of REQUIRED_COLLECTIONS) {
    const serverItems = structuredClone(serverState[col] ?? []);
    const localEditVersionAtMerge = tracker.getVersion(col);

    if (!dirtyTabs.has(col)) {
      plans.push({
        collection: col,
        kind: 'clean_refresh',
        localEditVersionAtMerge,
        merged: serverItems,
        serverItems: structuredClone(serverItems),
        conflicts: [],
        autoMergedCount: 0,
      });
      continue;
    }

    const baseItems = structuredClone(baselines.get(col)?.items ?? []);
    const localItems = structuredClone(localState[col] ?? []);

    const dupErr =
      validateUniqueIds(baseItems, `${col} (base)`) ??
      validateUniqueIds(localItems, `${col} (local)`) ??
      validateUniqueIds(serverItems, `${col} (server)`);

    if (dupErr) {
      ambiguousCollections.push({ collection: col, reason: dupErr });
      plans.push({
        collection: col,
        kind: 'ambiguous_ids',
        localEditVersionAtMerge,
        merged: localItems,
        serverItems,
        conflicts: [],
        autoMergedCount: 0,
        error: dupErr,
      });
      continue;
    }

    const mergeResult = threeWayMergeCollection(baseItems, localItems, serverItems);
    const taggedConflicts = mergeResult.conflicts.map((c) => ({ ...c, collection: col }));
    allConflicts.push(...taggedConflicts);
    totalAutoMerged += mergeResult.autoMergedCount;

    plans.push({
      collection: col,
      kind: taggedConflicts.length > 0 ? 'conflict' : 'auto_merge',
      localEditVersionAtMerge,
      merged: mergeResult.merged,
      serverItems,
      conflicts: taggedConflicts,
      autoMergedCount: mergeResult.autoMergedCount,
    });
  }

  return {
    ok: ambiguousCollections.length === 0,
    serverRevisionId,
    plans,
    allConflicts,
    totalAutoMerged,
    ambiguousCollections,
  };
}

export const ALLOWED_ARCHIVE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
export const MAX_ARCHIVE_PHOTO_BYTES = 10 * 1024 * 1024;
export const MAX_ARCHIVE_TOTAL_BYTES = 50 * 1024 * 1024;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

export interface DecodedArchivePhoto {
  key: string;
  ownerCollection: 'team' | 'projects';
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  bytes: Uint8Array;
}

export interface ArchivePhotoBinding {
  key: string;
  ownerCollection: 'team' | 'projects';
  ownerId: string;
  photo: DecodedArchivePhoto;
}

export interface ArchiveDiffSummary {
  format: 'v2' | 'legacy';
  counts: Record<CollectionName, number>;
  photosCount: number;
  cloudMediaRefsCount: number;
  externalMediaRefsCount: number;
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
      photoBindings: ArchivePhotoBinding[];
      packageId: string;
      diff: ArchiveDiffSummary;
    }
  | {
      ok: false;
      error: string;
      details: string[];
    };

function hasValidImageSignature(bytes: Uint8Array, mimeType: string): boolean {
  if (mimeType === 'image/png') {
    if (bytes.length < 8) return false;
    return (
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    );
  }
  if (mimeType === 'image/jpeg') {
    if (bytes.length < 3) return false;
    return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (mimeType === 'image/webp') {
    if (bytes.length < 12) return false;
    return (
      bytes[0] === 0x52 && // R
      bytes[1] === 0x49 && // I
      bytes[2] === 0x46 && // F
      bytes[3] === 0x46 && // F
      bytes[8] === 0x57 && // W
      bytes[9] === 0x45 && // E
      bytes[10] === 0x42 && // B
      bytes[11] === 0x50 // P
    );
  }
  return false;
}

function estimateBase64Bytes(cleanB64: string): number {
  const padding = cleanB64.endsWith('==') ? 2 : cleanB64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((cleanB64.length * 3) / 4) - padding);
}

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

function resolvePhotoBinding(
  photo: DecodedArchivePhoto,
  content: CmsState
): { ownerId?: string; error?: string } {
  const { key, ownerCollection } = photo;
  if (key.startsWith('idx:') || key.startsWith('project-idx:')) {
    return {
      error: `Photo "${key}": array-position key is ambiguous and cannot be matched safely without a stable record ID.`,
    };
  }
  if (ownerCollection === 'team') {
    if (key.startsWith('id:')) {
      const targetId = key.slice(3).trim();
      const matches = content.team.filter((m) => m.id === targetId);
      if (matches.length !== 1) {
        return { error: `Photo "${key}": unresolved team reference ("${targetId}" not found).` };
      }
      return { ownerId: matches[0].id };
    }
    if (key.startsWith('email:')) {
      const email = key.slice(6).trim().toLowerCase();
      const matches = content.team.filter((m) => (m.email ?? '').trim().toLowerCase() === email);
      if (matches.length === 0) {
        return { error: `Photo "${key}": unresolved team email reference.` };
      }
      if (matches.length > 1) {
        return { error: `Photo "${key}": ambiguous team email reference (${matches.length} matches).` };
      }
      return { ownerId: matches[0].id };
    }
    return { error: `Photo "${key}": unreferenced or unsupported team key format.` };
  }

  // projects
  if (key.startsWith('project:')) {
    const targetSlug = key.slice(8).trim().toLowerCase();
    const matches = content.projects.filter((p) => p.id.trim().toLowerCase() === targetSlug);
    if (matches.length !== 1) {
      return { error: `Photo "${key}": unresolved project reference ("${targetSlug}" not found).` };
    }
    return { ownerId: matches[0].id };
  }
  return { error: `Photo "${key}": unreferenced or unsupported project key format.` };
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
 * NEW-01 / R3-03: Strict archive format detection & integrity validation (2A–2D).
 * - v2 requires status === 'complete', content object, photos array, non-negative integer counts,
 *   exact photosExported === photos.length, unique keys, allowed MIME, declared size,
 *   mandatory valid SHA-256, image signature magic bytes, size limits before allocation,
 *   and unambiguous record-ID reference binding.
 * - Legacy flat JSON (no schemaVersion) is accepted strictly as content-only input.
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
  const details: string[] = [];

  if ('schemaVersion' in root) {
    if (root.schemaVersion !== 2) {
      return {
        ok: false,
        error: `Unsupported archive schemaVersion (${String(root.schemaVersion)}).`,
        details: ['Only schemaVersion 2 or legacy flat JSON backups are supported.'],
      };
    }
    if (root.status !== 'complete') {
      return {
        ok: false,
        error: root.status === 'incomplete' ? 'Archive is marked incomplete.' : 'Version 2 archive must declare status "complete".',
        details: Array.isArray(root.unreadableKeys) && root.unreadableKeys.length > 0
          ? root.unreadableKeys.map((k) => `Unreadable photo: ${String(k)}`)
          : [`Expected status "complete", found ${JSON.stringify(root.status)}.`],
      };
    }
    if (Array.isArray(root.unreadableKeys) && root.unreadableKeys.length > 0) {
      return {
        ok: false,
        error: 'Archive reports unreadable photo files.',
        details: root.unreadableKeys.map((k) => `Unreadable photo: ${String(k)}`),
      };
    }
    if (!root.content || typeof root.content !== 'object' || Array.isArray(root.content)) {
      return {
        ok: false,
        error: 'Version 2 archive is missing nested "content".',
        details: ['Expected collections under root.content.'],
      };
    }
    if (!Array.isArray(root.photos)) {
      return {
        ok: false,
        error: 'Version 2 archive is missing a "photos" array.',
        details: ['Expected root.photos to be an array (empty [] for zero-photo archives).'],
      };
    }
    format = 'v2';
    contentObj = root.content as Record<string, unknown>;
    rawPhotos = root.photos;

    // 2A: Validate non-negative integer counts and declared photosExported vs actual array length.
    if (!root.counts || typeof root.counts !== 'object' || Array.isArray(root.counts)) {
      details.push('Version 2 archive is missing a "counts" object.');
    } else {
      const c = root.counts as Record<string, unknown>;
      for (const [k, v] of Object.entries(c)) {
        if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) {
          details.push(`counts.${k} must be a non-negative integer (found ${JSON.stringify(v)}).`);
        }
      }
      if (typeof c.photosUnreadable === 'number' && c.photosUnreadable > 0) {
        details.push(`Archive declares ${c.photosUnreadable} unreadable photo(s).`);
      }
      if (typeof c.photosExported !== 'number' || !Number.isInteger(c.photosExported) || c.photosExported < 0) {
        details.push('counts.photosExported must be a non-negative integer.');
      } else if (c.photosExported !== rawPhotos.length) {
        details.push(
          `Photo count mismatch: expected ${c.photosExported} photo(s) from counts.photosExported, found ${rawPhotos.length}.`
        );
      }
    }
  } else {
    format = 'legacy';
    contentObj = root;
  }

  for (const col of REQUIRED_COLLECTIONS) {
    if (!Array.isArray(contentObj[col])) {
      details.push(`Missing or invalid collection "${col}".`);
      continue;
    }
    const idErr = validateUniqueIds(contentObj[col] as unknown[], col);
    if (idErr) details.push(idErr);
    if (format === 'v2' && root.counts && typeof root.counts === 'object' && !Array.isArray(root.counts)) {
      const declared = (root.counts as Record<string, unknown>)[col];
      const actual = (contentObj[col] as unknown[]).length;
      if (typeof declared === 'number' && Number.isInteger(declared) && declared !== actual) {
        details.push(`Collection "${col}" count mismatch: expected ${declared}, found ${actual}.`);
      }
    }
  }

  const photos: DecodedArchivePhoto[] = [];
  const seenKeys = new Set<string>();
  let totalDecodedBytes = 0;

  if (format === 'v2') {
    for (let i = 0; i < rawPhotos.length; i += 1) {
      const p = rawPhotos[i] as Record<string, unknown> | null;
      if (!p || typeof p !== 'object' || Array.isArray(p)) {
        details.push(`photos[${i}] is invalid.`);
        continue;
      }
      const key = typeof p.key === 'string' ? p.key.trim() : '';
      if (!key) {
        details.push(`photos[${i}] is missing a non-empty "key".`);
        continue;
      }
      if (seenKeys.has(key)) {
        details.push(`Duplicate photo key "${key}".`);
        continue;
      }
      seenKeys.add(key);

      if (p.ownerCollection !== 'team' && p.ownerCollection !== 'projects') {
        details.push(`Photo "${key}": unsupported ownerCollection (${JSON.stringify(p.ownerCollection)}).`);
        continue;
      }
      const mimeType = typeof p.mimeType === 'string' ? p.mimeType.trim().toLowerCase() : '';
      if (!ALLOWED_ARCHIVE_MIMES.has(mimeType)) {
        details.push(`Photo "${key}": unsupported MIME type "${mimeType || 'missing'}".`);
        continue;
      }
      const expectedSize = p.sizeBytes;
      if (typeof expectedSize !== 'number' || !Number.isInteger(expectedSize) || expectedSize <= 0) {
        details.push(`Photo "${key}": declared sizeBytes must be a positive integer.`);
        continue;
      }
      if (expectedSize > MAX_ARCHIVE_PHOTO_BYTES) {
        details.push(`Photo "${key}": size ${expectedSize} exceeds 10 MB limit.`);
        continue;
      }
      const expectedSha = typeof p.sha256 === 'string' ? p.sha256.trim().toLowerCase() : '';
      if (!SHA256_HEX_RE.test(expectedSha)) {
        details.push(`Photo "${key}": missing or invalid required SHA-256 checksum.`);
        continue;
      }
      const b64 = typeof p.dataBase64 === 'string' ? p.dataBase64.trim() : '';
      if (!b64) {
        details.push(`Photo "${key}": missing base64 data.`);
        continue;
      }
      // 2B: Enforce per-file and total limits BEFORE allocating decoded buffers.
      const estBytes = estimateBase64Bytes(b64);
      if (estBytes > MAX_ARCHIVE_PHOTO_BYTES) {
        details.push(`Photo "${key}": encoded payload exceeds 10 MB per-file limit.`);
        continue;
      }
      if (totalDecodedBytes + estBytes > MAX_ARCHIVE_TOTAL_BYTES) {
        details.push(`Photo "${key}": archive exceeds 50 MB total decoded media limit.`);
        continue;
      }

      const bytes = decodeBase64(b64);
      if (!bytes) {
        details.push(`Photo "${key}": invalid base64 encoding.`);
        continue;
      }
      if (bytes.length !== expectedSize) {
        details.push(`Photo "${key}": byte count mismatch (expected ${expectedSize}, got ${bytes.length}).`);
        continue;
      }
      totalDecodedBytes += bytes.length;

      if (!hasValidImageSignature(bytes, mimeType)) {
        details.push(`Photo "${key}": invalid image signature for ${mimeType}.`);
        continue;
      }
      const actualSha = await computeSha256Hex(bytes);
      if (actualSha !== expectedSha) {
        details.push(`Photo "${key}": SHA-256 checksum mismatch.`);
        continue;
      }
      photos.push({
        key,
        ownerCollection: p.ownerCollection,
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

  // 2C: Reconcile archive photo keys against stable team/project IDs without array-position guessing.
  const photoBindings: ArchivePhotoBinding[] = [];
  const usedTargets = new Set<string>();
  for (const photo of photos) {
    const resolved = resolvePhotoBinding(photo, nextContent);
    if (resolved.error || !resolved.ownerId) {
      details.push(resolved.error ?? `Photo "${photo.key}": unable to resolve target record.`);
      continue;
    }
    const targetKey = `${photo.ownerCollection}:${resolved.ownerId}`;
    if (usedTargets.has(targetKey)) {
      details.push(`Ambiguous mapping: multiple archive photos target ${targetKey}.`);
      continue;
    }
    usedTargets.add(targetKey);
    photoBindings.push({
      key: photo.key,
      ownerCollection: photo.ownerCollection,
      ownerId: resolved.ownerId,
      photo,
    });
  }

  if (details.length > 0) {
    return {
      ok: false,
      error: 'Archive reference validation failed. Previous draft left unchanged.',
      details,
    };
  }

  // Distinguish cloud (mediaId) and external (http/https) references in preview summary.
  let cloudMediaRefsCount = 0;
  let externalMediaRefsCount = 0;
  for (const m of nextContent.team) {
    if (m.mediaId) cloudMediaRefsCount += 1;
    else if (m.photoUrl && /^https?:\/\//i.test(m.photoUrl)) externalMediaRefsCount += 1;
  }
  for (const p of nextContent.projects) {
    if (p.mediaId) cloudMediaRefsCount += 1;
    else if (p.imageUrl && /^https?:\/\//i.test(p.imageUrl)) externalMediaRefsCount += 1;
  }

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

  const packageFingerprintSource = JSON.stringify({
    contentHashSource: nextContent.updatedAt,
    photoHashes: photos.map((p) => `${p.key}:${p.sha256}`).sort(),
    counts,
  });
  const packageId = await computeSha256Hex(new TextEncoder().encode(packageFingerprintSource));

  return {
    ok: true,
    format,
    content: nextContent,
    photos,
    photoBindings,
    packageId,
    diff: {
      format,
      counts,
      photosCount: photos.length,
      cloudMediaRefsCount,
      externalMediaRefsCount,
      addedIds,
      changedIds,
      removedIds,
    },
  };
}

/**
 * R3-02 (2G): Returns a cloned content object with every archive photo binding
 * rewritten to its finalized destination mediaId and fresh public display URL.
 */
export function rewriteContentWithRestoredMedia(
  content: CmsState,
  bindings: readonly ArchivePhotoBinding[],
  uploadedByKey: ReadonlyMap<string, { mediaId: string; url: string }>
): CmsState {
  const cloned = structuredClone(content);
  for (const binding of bindings) {
    const uploaded = uploadedByKey.get(binding.key);
    if (!uploaded) {
      throw new Error(`Missing finalized upload for archive photo "${binding.key}".`);
    }
    if (binding.ownerCollection === 'team') {
      const member = cloned.team.find((m) => m.id === binding.ownerId);
      if (!member) throw new Error(`Team member "${binding.ownerId}" not found while mapping "${binding.key}".`);
      member.mediaId = uploaded.mediaId;
      member.photoUrl = uploaded.url;
    } else {
      const project = cloned.projects.find((p) => p.id === binding.ownerId);
      if (!project) throw new Error(`Project "${binding.ownerId}" not found while mapping "${binding.key}".`);
      project.mediaId = uploaded.mediaId;
      project.imageUrl = uploaded.url;
    }
  }
  return cloned;
}

export interface ImportPreviewSnapshot {
  previewSeq: number;
  packageId: string;
  userId: string;
  siteKey: string;
  baseRevisionId: string | null;
  editVersions: Map<CollectionName, number>;
}

export interface ImportPreviewDiff {
  stale: boolean;
  reasons: string[];
  changedTabs: CollectionName[];
}

/**
 * R4-01 (1.2): Captures the exact preview identity and per-tab edit counters
 * so confirmation cannot silently apply against modified editor work or a new revision.
 */
export function captureImportPreviewSnapshot(input: {
  previewSeq: number;
  packageId: string;
  userId: string;
  siteKey: string;
  baseRevisionId: string | null;
  tracker: TabEditTracker;
}): ImportPreviewSnapshot {
  const editVersions = new Map<CollectionName, number>();
  for (const col of REQUIRED_COLLECTIONS) {
    editVersions.set(col, input.tracker.getVersion(col));
  }
  return {
    previewSeq: input.previewSeq,
    packageId: input.packageId,
    userId: input.userId,
    siteKey: input.siteKey,
    baseRevisionId: input.baseRevisionId,
    editVersions,
  };
}

/**
 * R4-01 (1.3): Compares a captured preview snapshot against live editor state
 * BEFORE any media upload or draft write begins.
 */
export function diffImportPreviewSnapshot(
  snapshot: ImportPreviewSnapshot,
  live: {
    activePreviewSeq: number;
    userId: string | null;
    siteKey: string;
    baseRevisionId: string | null;
    tracker: TabEditTracker;
  }
): ImportPreviewDiff {
  const reasons: string[] = [];
  const changedTabs: CollectionName[] = [];

  if (snapshot.previewSeq !== live.activePreviewSeq) {
    reasons.push('A newer archive preview or file change invalidated this confirmation.');
  }
  if (snapshot.userId !== live.userId) {
    reasons.push('Signed-in user changed since the archive was previewed.');
  }
  if (snapshot.siteKey !== live.siteKey) {
    reasons.push('Target site changed since the archive was previewed.');
  }
  if (snapshot.baseRevisionId !== live.baseRevisionId) {
    reasons.push(
      `Working draft revision changed (${snapshot.baseRevisionId ?? 'none'} → ${live.baseRevisionId ?? 'none'}).`
    );
  }

  for (const col of REQUIRED_COLLECTIONS) {
    const prev = snapshot.editVersions.get(col) ?? 0;
    const curr = live.tracker.getVersion(col);
    if (curr !== prev) {
      changedTabs.push(col);
    }
  }
  if (changedTabs.length > 0) {
    reasons.push(`Unsaved edits changed after preview in: ${changedTabs.join(', ')}.`);
  }

  return {
    stale: reasons.length > 0,
    reasons,
    changedTabs,
  };
}

// Documented server-generated metadata excluded when comparing reset draft content (R5-01).
const SERVER_GENERATED_META_KEYS = new Set(['createdAt', 'updatedAt']);

function normalizeForResetCompare(value: unknown): unknown {
  if (typeof value === 'string') {
    return value.trim();
  }
  if (Array.isArray(value)) {
    return value.map((item) => normalizeForResetCompare(item));
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const normalized: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      if (SERVER_GENERATED_META_KEYS.has(key)) continue;
      if (record[key] === undefined) continue;
      normalized[key] = normalizeForResetCompare(record[key]);
    }
    return normalized;
  }
  return value;
}

export interface ResetDraftVerificationResult {
  ok: boolean;
  reasons: string[];
}

/**
 * R5-01: Strictly verifies that a persisted server reset draft matches the submitted defaults:
 * - exact revision ID match
 * - exact published pointer match (including when initially null!)
 * - exact ordered IDs with zero duplicates across all 7 collections
 * - normalized deep equality across all editable fields and media references
 *   (excluding only documented server-generated metadata: createdAt, updatedAt).
 */
export function compareResetDraftVerification(input: {
  expectedRevisionId: string;
  actualRevisionId: string | null;
  expectedActiveRevisionId: string | null;
  actualActiveRevisionId: string | null;
  expectedContent: CmsState;
  actualContent: CmsState | null;
}): ResetDraftVerificationResult {
  const reasons: string[] = [];

  if (!input.actualRevisionId || input.actualRevisionId !== input.expectedRevisionId) {
    reasons.push(
      `Revision ID mismatch (expected ${input.expectedRevisionId}, got ${input.actualRevisionId ?? 'none'}).`
    );
  }

  // Strict check even when expectedActiveRevisionId is null!
  if (input.actualActiveRevisionId !== input.expectedActiveRevisionId) {
    reasons.push(
      `Published pointer changed (expected ${input.expectedActiveRevisionId ?? 'null'}, got ${input.actualActiveRevisionId ?? 'null'}).`
    );
  }

  if (!input.actualContent) {
    reasons.push('Server returned no draft content.');
    return { ok: false, reasons };
  }

  for (const col of REQUIRED_COLLECTIONS) {
    const expectedList = input.expectedContent[col] as unknown as Record<string, unknown>[];
    const actualList = input.actualContent[col] as unknown as Record<string, unknown>[];

    if (!Array.isArray(expectedList) || !Array.isArray(actualList)) {
      reasons.push(`${col}: expected an array.`);
      continue;
    }

    const dupErr = validateUniqueIds(actualList, col);
    if (dupErr) {
      reasons.push(dupErr);
      continue;
    }

    if (actualList.length !== expectedList.length) {
      reasons.push(`${col}: length mismatch (expected ${expectedList.length}, got ${actualList.length}).`);
      continue;
    }

    for (let i = 0; i < expectedList.length; i += 1) {
      const expItem = expectedList[i]!;
      const actItem = actualList[i]!;
      if (expItem.id !== actItem.id) {
        reasons.push(
          `${col}[${i}]: order/ID mismatch (expected "${String(expItem.id)}", got "${String(actItem.id)}").`
        );
        break;
      }

      const expNorm = normalizeForResetCompare(expItem) as Record<string, unknown>;
      const actNorm = normalizeForResetCompare(actItem) as Record<string, unknown>;
      const allKeys = new Set([...Object.keys(expNorm), ...Object.keys(actNorm)]);
      for (const key of allKeys) {
        if (JSON.stringify(expNorm[key]) !== JSON.stringify(actNorm[key])) {
          reasons.push(
            `${col}[${i}] (${String(expItem.id)}).${key}: value mismatch.`
          );
          break;
        }
      }
      if (reasons.length >= 6) break;
    }
    if (reasons.length >= 6) break;
  }

  return {
    ok: reasons.length === 0,
    reasons,
  };
}
