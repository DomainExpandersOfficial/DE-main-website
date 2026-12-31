// Full-quality image storage using IndexedDB (no resizing, no re-compression).
const DB_NAME = 'de_cms_media_v1';
const DB_VERSION = 1;
const STORE_NAME = 'team_photos';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
  });
}

export async function saveTeamPhoto(key: string, file: Blob): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(file, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Photo save failed'));
  });
}

export async function getTeamPhoto(key: string): Promise<Blob | undefined> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(key);
    req.onsuccess = () => resolve(req.result as Blob | undefined);
    req.onerror = () => reject(req.error ?? new Error('Photo read failed'));
  });
}

export async function deleteTeamPhoto(key: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Photo delete failed'));
  });
}

export async function clearAllTeamPhotos(): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Photo clear failed'));
  });
}

export function teamPhotoKey(email: string, index: number): string {
  const slug = email.trim().toLowerCase();
  return slug ? `email:${slug}` : `idx:${index}`;
}

export function stableTeamPhotoKey(member: { id?: string; email: string }, index: number): string {
  if (member.id && member.id.trim()) {
    return `id:${member.id.trim()}`;
  }
  return teamPhotoKey(member.email, index);
}

/**
 * Loads a team photo preferring the stable ID key, then falling back to legacy
 * email/index keys so existing uploaded photos are preserved after upgrades.
 */
export async function loadTeamPhotoWithFallback(
  member: { id?: string; email: string },
  index: number
): Promise<Blob | undefined> {
  if (member.id && member.id.trim()) {
    const byId = await getTeamPhoto(`id:${member.id.trim()}`).catch(() => undefined);
    if (byId) return byId;
  }
  const byEmail = member.email.trim()
    ? await getTeamPhoto(`email:${member.email.trim().toLowerCase()}`).catch(() => undefined)
    : undefined;
  if (byEmail) return byEmail;
  return getTeamPhoto(`idx:${index}`).catch(() => undefined);
}

export function projectPhotoKey(id: string, index: number): string {
  const slug = id.trim().toLowerCase();
  return slug ? `project:${slug}` : `project-idx:${index}`;
}

export interface ExportedPhotoEntry {
  key: string;
  mimeType: string;
  sizeBytes: number;
  blob: Blob;
}

/**
 * Dumps all IndexedDB photos with their original keys for Phase 2E migration backup.
 */
export async function exportAllPhotos(): Promise<ExportedPhotoEntry[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const entries: ExportedPhotoEntry[] = [];
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const req = store.openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) {
        resolve(entries);
        return;
      }
      const blob = cursor.value as Blob;
      if (blob instanceof Blob) {
        entries.push({
          key: String(cursor.key),
          mimeType: blob.type || 'application/octet-stream',
          sizeBytes: blob.size,
          blob,
        });
      }
      cursor.continue();
    };
    req.onerror = () => reject(req.error ?? new Error('Photo export failed'));
  });
}
