import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { loadEnv } from '../lib/env.js';
import {
  createFilesystemBackupStore,
  createSupabaseTargetStorageAdapter,
  restoreCloudBackupWithoutSource,
  type CloudBackupSnapshot,
} from '../modules/content/cloudBackup.js';
import { createPrismaContentStore } from '../modules/content/prismaStore.js';

function readArg(flag: string): string | null {
  const idx = process.argv.indexOf(flag);
  if (idx < 0 || idx + 1 >= process.argv.length) return null;
  return process.argv[idx + 1];
}

/**
 * R4-03 (3.5–3.8, T03B): Source-denied recovery CLI.
 * Usage:
 *   npm run backup:restore -- --run <runId> --dry-run
 *   npm run backup:restore -- --run <runId> --apply --author-id <userId>
 *
 * Notice: NEVER connects to source Supabase storage!
 * Uses TARGET_SUPABASE_URL / TARGET_SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_* in an isolated recovery env).
 * Always saves the restored content as a SEPARATE DRAFT revision leaving activeRevisionId untouched.
 */
async function main() {
  const env = loadEnv();
  const runId = readArg('--run');
  const apply = process.argv.includes('--apply');
  const dryRun = process.argv.includes('--dry-run') || !apply;
  const authorId = readArg('--author-id') ?? process.env.RESTORE_AUTHOR_ID ?? null;

  if (!env.BACKUP_DIR) {
    throw new Error('BACKUP_DIR must point to the durable backup store.');
  }
  if (!runId) {
    throw new Error('Pass --run <runId> (see <BACKUP_DIR>/latest-verified.json).');
  }

  const rootDir = path.resolve(env.BACKUP_DIR);
  const backupStore = createFilesystemBackupStore(rootDir);
  const rawSnapshot = await backupStore.getObject(`snapshots/${runId}.json`);
  if (!rawSnapshot) {
    throw new Error(`Snapshot not found for runId "${runId}" in ${rootDir}.`);
  }
  const snapshot = JSON.parse(rawSnapshot.toString('utf8')) as CloudBackupSnapshot;

  if (dryRun) {
    // Full preflight verification (size + SHA-256) with zero writes to any DB or bucket!
    let verified = 0;
    const failures: { mediaId: string; storageKey: string; reason: string }[] = [];
    const seen = new Set<string>();
    for (const obj of snapshot.copiedObjects) {
      if (seen.has(obj.mediaId)) continue;
      seen.add(obj.mediaId);
      const bytes = await backupStore.getObject(obj.backupKey);
      if (!bytes) {
        failures.push({ mediaId: obj.mediaId, storageKey: obj.storageKey, reason: 'backup_object_missing' });
        continue;
      }
      const actualSha = crypto.createHash('sha256').update(bytes).digest('hex');
      if (bytes.length !== obj.sizeBytes || actualSha !== obj.sha256.toLowerCase()) {
        failures.push({ mediaId: obj.mediaId, storageKey: obj.storageKey, reason: 'backup_checksum_mismatch' });
        continue;
      }
      verified += 1;
    }

    console.log(
      JSON.stringify(
        {
          mode: 'dry-run',
          runId,
          snapshotStatus: snapshot.status,
          verifiedUniqueAssets: verified,
          failures,
          ok: snapshot.status === 'complete' && failures.length === 0,
        },
        null,
        2
      )
    );
    if (snapshot.status !== 'complete' || failures.length > 0) {
      process.exitCode = 1;
    }
    return;
  }

  const targetUrl = process.env.TARGET_SUPABASE_URL ?? env.SUPABASE_URL;
  const targetKey = process.env.TARGET_SUPABASE_SERVICE_ROLE_KEY ?? env.SUPABASE_SERVICE_ROLE_KEY;
  const targetPublic = process.env.TARGET_SUPABASE_PUBLIC_BUCKET ?? env.SUPABASE_STORAGE_PUBLIC_BUCKET;
  const targetPrivate = process.env.TARGET_SUPABASE_PRIVATE_BUCKET ?? env.SUPABASE_STORAGE_PRIVATE_BUCKET;

  if (!targetUrl || !targetKey) {
    throw new Error('Target storage credentials (TARGET_SUPABASE_URL & TARGET_SUPABASE_SERVICE_ROLE_KEY) are required for --apply.');
  }
  if (!authorId) {
    throw new Error('--author-id <userId> (or RESTORE_AUTHOR_ID) is required for --apply.');
  }

  const prisma = new PrismaClient({ datasources: { db: { url: env.DATABASE_URL } } });
  try {
    const contentStore = createPrismaContentStore(prisma);
    const targetStorage = createSupabaseTargetStorageAdapter({
      supabaseUrl: targetUrl,
      serviceRoleKey: targetKey,
      publicBucket: targetPublic,
      privateBucket: targetPrivate,
    });

    const restoreReport = await restoreCloudBackupWithoutSource({
      snapshot,
      backupStore,
      targetStorage,
      createMediaRecord: async (asset) => {
        const storageKey = `restored/${runId}/${asset.visibility.toLowerCase()}/${crypto.randomUUID()}-${path.basename(asset.storageKey)}`;
        // R5-03: Create PENDING ONLY — never mark READY before upload + read-back verification!
        const created = await contentStore.createPendingMedia({
          visibility: asset.visibility,
          storageKey,
          mimeType: asset.mimeType,
          expectedSizeBytes: asset.sizeBytes,
          uploadedById: authorId,
        });
        return {
          mediaId: created.id,
          storageKey: created.storageKey,
          visibility: created.visibility,
        };
      },
      markMediaReady: async ({ mediaId, sizeBytes, sha256, mimeType }) => {
        await contentStore.updateMediaStatus({
          id: mediaId,
          status: 'READY',
          actualSizeBytes: sizeBytes,
          sha256,
          mimeType,
        });
      },
      markMediaFailed: async ({ mediaId }) => {
        await contentStore.updateMediaStatus({
          id: mediaId,
          status: 'QUARANTINED',
        });
      },
    });

    if (!restoreReport.ok || !restoreReport.content) {
      console.log(JSON.stringify({ mode: 'apply', ...restoreReport }, null, 2));
      process.exitCode = 1;
      return;
    }

    const working = await contentStore.getWorkingDraft(snapshot.revision.siteKey);
    const imported = await contentStore.importDraftRevision({
      siteKey: snapshot.revision.siteKey,
      content: restoreReport.content,
      baseRevisionId: working.revision?.id ?? null,
      authorId,
      requestId: `restore-${runId}`,
      changeSummary: `Recovered from backup run ${runId} (rev-${snapshot.revision.revisionNumber})`,
    });

    if (imported.conflict) {
      throw new Error(`Working draft changed during restore (currentRevisionId: ${imported.currentRevisionId ?? 'none'}).`);
    }

    const reportPath = path.join(rootDir, 'runs', `restore-${runId}.json`);
    const summary = {
      mode: 'apply',
      ok: true,
      runId,
      restoredFromRevision: snapshot.revision.revisionNumber,
      createdDraftRevisionId: imported.revision.id,
      createdDraftRevisionNumber: imported.revision.revisionNumber,
      uniqueAssetsRestored: restoreReport.uniqueAssetsRestored,
      referencesRewritten: restoreReport.referencesRewritten,
      elapsedMs: restoreReport.elapsedMs,
      publishedPointerUntouched: true,
    };
    await fs.writeFile(reportPath, JSON.stringify(summary, null, 2), 'utf8');
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(JSON.stringify({ event: 'restore.fatal', error: err instanceof Error ? err.message : String(err) }));
  process.exit(1);
});
