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
import { validateRecoveryTargetConfig } from '../modules/content/recoveryGuard.js';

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
 *   npm run backup:restore -- --run <runId> --apply --allow-in-place --author-id <userId>
 *
 * Notice: NEVER connects to or falls back to source DATABASE_URL / SUPABASE_*!
 * Requires explicit TARGET_DATABASE_URL, TARGET_SUPABASE_URL, TARGET_SUPABASE_SERVICE_ROLE_KEY,
 * TARGET_SUPABASE_PUBLIC_BUCKET, and TARGET_SUPABASE_PRIVATE_BUCKET for --apply.
 * Intentional in-place recovery requires --allow-in-place explicitly.
 * Always saves the restored content as a SEPARATE DRAFT revision leaving activeRevisionId untouched.
 */
async function main() {
  const env = loadEnv();
  const runId = readArg('--run');
  const apply = process.argv.includes('--apply');
  const allowInPlace = process.argv.includes('--allow-in-place');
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

  // R6-04 / R7-02: Explicit, complete recovery target + approved pairing profile validation — ZERO fallback!
  const targetValidation = validateRecoveryTargetConfig({
    targetDatabaseUrl: process.env.TARGET_DATABASE_URL ?? null,
    targetSupabaseUrl: process.env.TARGET_SUPABASE_URL ?? null,
    targetServiceRoleKey: process.env.TARGET_SUPABASE_SERVICE_ROLE_KEY ?? null,
    targetPublicBucket: process.env.TARGET_SUPABASE_PUBLIC_BUCKET ?? null,
    targetPrivateBucket: process.env.TARGET_SUPABASE_PRIVATE_BUCKET ?? null,
    sourceDatabaseUrl: env.DATABASE_URL,
    sourceSupabaseUrl: env.SUPABASE_URL ?? null,
    approvedProfile: {
      dbHost: process.env.RECOVERY_EXPECTED_DB_HOST ?? null,
      dbName: process.env.RECOVERY_EXPECTED_DB_NAME ?? null,
      dbTenantRef: process.env.RECOVERY_EXPECTED_DB_TENANT_REF ?? null,
      supabaseRef: process.env.RECOVERY_EXPECTED_SUPABASE_REF ?? null,
      publicBucket: process.env.RECOVERY_EXPECTED_PUBLIC_BUCKET ?? null,
      privateBucket: process.env.RECOVERY_EXPECTED_PRIVATE_BUCKET ?? null,
    },
    allowInPlace,
  });

  if (!targetValidation.ok) {
    throw new Error(targetValidation.reason);
  }
  if (!authorId) {
    throw new Error('--author-id <userId> (or RESTORE_AUTHOR_ID) is required for --apply.');
  }

  // Construct Prisma STRICTLY with TARGET_DATABASE_URL (never source DATABASE_URL!).
  const prisma = new PrismaClient({ datasources: { db: { url: targetValidation.targetDatabaseUrl } } });
  try {
    // R6-04 (02): Verify author exists and is ACTIVE in the target DB BEFORE any media rows/uploads!
    const targetAuthor = await prisma.user.findUnique({
      where: { id: authorId },
      select: { id: true, status: true },
    });
    if (!targetAuthor || targetAuthor.status !== 'ACTIVE') {
      throw new Error(`Restore author "${authorId}" does not exist or is not ACTIVE in the target database.`);
    }

    const contentStore = createPrismaContentStore(prisma);
    const targetStorage = createSupabaseTargetStorageAdapter({
      supabaseUrl: targetValidation.targetSupabaseUrl,
      serviceRoleKey: targetValidation.targetServiceRoleKey,
      publicBucket: targetValidation.targetPublicBucket,
      privateBucket: targetValidation.targetPrivateBucket,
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
      recoveryMode: targetValidation.mode,
      targetAliases: {
        database: targetValidation.targetDatabase.redactedAlias,
        storage: targetValidation.targetStorage.redactedAlias,
        publicBucket: targetValidation.targetPublicBucket,
        privateBucket: targetValidation.targetPrivateBucket,
      },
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
