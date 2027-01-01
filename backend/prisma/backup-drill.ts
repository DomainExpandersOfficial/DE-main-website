import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { loadEnv } from '../src/lib/env.js';
import {
  createCloudBackupSnapshot,
  createFilesystemBackupStore,
  restoreCloudBackupWithoutSource,
} from '../src/modules/content/cloudBackup.js';
import { createPrismaContentStore } from '../src/modules/content/prismaStore.js';
import { createSupabaseStorageAdapter } from '../src/modules/content/supabaseStorage.js';

/**
 * R3-05 (T05) CLI Backup & Source-Denied Restore Drill:
 *   node --env-file=.env --import tsx prisma/backup-drill.ts
 *
 * Reads the live active published revision + real Supabase Storage object bytes
 * into an isolated local off-bucket directory, verifies SHA-256 checksums,
 * and proves restoration WITHOUT passing sourceStorage into the restore step.
 */
async function main() {
  const env = loadEnv();
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for live backup drill.');
  }

  const prisma = new PrismaClient({ datasources: { db: { url: env.DATABASE_URL } } });
  const backupDir = await fs.mkdtemp(path.join(os.tmpdir(), 'de-r3-05-drill-'));

  try {
    const contentStore = createPrismaContentStore(prisma);
    const active = await contentStore.getActivePublished('default');
    if (!active) {
      throw new Error('No active published revision found for site "default".');
    }
    const allMedia = await contentStore.listAllMedia();
    const sourceStorage = createSupabaseStorageAdapter({
      supabaseUrl: env.SUPABASE_URL,
      serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY,
      publicBucket: env.SUPABASE_PUBLIC_BUCKET,
      privateBucket: env.SUPABASE_PRIVATE_BUCKET,
    });
    const backupStore = createFilesystemBackupStore(backupDir);
    const runId = `drill-${new Date().toISOString().replace(/[:.]/g, '-')}`;

    const snapshot = await createCloudBackupSnapshot({
      runId,
      revision: active,
      allMedia,
      sourceStorage,
      backupStore,
    });

    console.log('BACKUP_SNAPSHOT:', JSON.stringify({
      runId: snapshot.runId,
      status: snapshot.status,
      revisionNumber: snapshot.revision.revisionNumber,
      uniqueAssetsCopied: snapshot.counts.uniqueAssetsCopied,
      totalReferences: snapshot.counts.totalReferences,
      externalRefs: snapshot.inventory.externalRefs.length,
      failures: snapshot.failures,
      retirePreviousBackup: snapshot.retirePreviousBackup,
      elapsedMs: snapshot.elapsedMs,
    }));

    // Source-denied restore test (NO sourceStorage passed!)
    const targetObjects = new Map<string, number>();
    let seq = 0;
    const restored = await restoreCloudBackupWithoutSource({
      snapshot,
      backupStore,
      targetStorage: {
        async writeObject({ storageKey, visibility, bytes }) {
          targetObjects.set(`${visibility}:${storageKey}`, bytes.length);
          return { url: `https://recovered.local/${visibility.toLowerCase()}/${storageKey}` };
        },
      },
      createMediaRecord: async (asset) => {
        seq += 1;
        return {
          mediaId: `med-drill-${seq}`,
          storageKey: `drill/${seq}-${path.basename(asset.storageKey)}`,
          visibility: asset.visibility,
        };
      },
    });

    console.log('SOURCE_DENIED_RESTORE:', JSON.stringify({
      ok: restored.ok,
      status: restored.status,
      restoredRevisionNumber: restored.restoredRevisionNumber,
      uniqueAssetsRestored: restored.uniqueAssetsRestored,
      referencesRewritten: restored.referencesRewritten,
      targetObjectCount: targetObjects.size,
      failures: restored.failures,
      elapsedMs: restored.elapsedMs,
    }));
  } finally {
    await prisma.$disconnect();
    await fs.rm(backupDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('BACKUP_DRILL_FAILED:', err instanceof Error ? err.message : err);
  process.exit(1);
});
