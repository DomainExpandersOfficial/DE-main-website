import { PrismaClient } from '@prisma/client';
import { loadEnv } from '../lib/env.js';
import { runPersistentBackupCycle } from '../modules/content/cloudBackup.js';
import { createPrismaContentStore } from '../modules/content/prismaStore.js';
import { createSupabaseStorageAdapter } from '../modules/content/supabaseStorage.js';

/**
 * R4-03 (3.1–3.4, T03A): Scheduled/manual persistent backup command.
 * Usage: npm run backup:run
 *
 * Requires BACKUP_DIR pointing to a durable off-bucket destination (never temp dir),
 * DATABASE_URL, SUPABASE_URL, and SUPABASE_SERVICE_ROLE_KEY.
 * Exits with code 1 if any copy fails verification so cron/CI monitors alert immediately.
 */
async function main() {
  const env = loadEnv();
  if (!env.BACKUP_DIR) {
    throw new Error('BACKUP_DIR must be set to a durable backup destination before running backup:run.');
  }
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for backup:run.');
  }

  const prisma = new PrismaClient({ datasources: { db: { url: env.DATABASE_URL } } });
  try {
    const contentStore = createPrismaContentStore(prisma);
    const activeRevision = await contentStore.getActivePublished('default');
    const working = await contentStore.getWorkingDraft('default');
    const allMedia = await contentStore.listAllMedia();

    const sourceStorage = createSupabaseStorageAdapter({
      supabaseUrl: env.SUPABASE_URL,
      serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY,
      publicBucket: env.SUPABASE_STORAGE_PUBLIC_BUCKET,
      privateBucket: env.SUPABASE_STORAGE_PRIVATE_BUCKET,
    });

    const result = await runPersistentBackupCycle({
      storeRootDir: env.BACKUP_DIR,
      activeRevision,
      draftRevision: working.revision,
      allMedia,
      sourceStorage,
      retentionDays: env.BACKUP_RETENTION_DAYS,
      minCompleteToKeep: env.BACKUP_RETENTION_MIN_COMPLETE,
      alertWebhookUrl: env.BACKUP_ALERT_WEBHOOK_URL,
      heartbeatIntervalMs: 30_000,
    });

    console.log(JSON.stringify(result, null, 2));
    if (result.status !== 'complete') {
      process.exitCode = 1;
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(JSON.stringify({ event: 'backup.fatal', error: err instanceof Error ? err.message : String(err) }));
  process.exit(1);
});
