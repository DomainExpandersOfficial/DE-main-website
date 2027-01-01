# Domain Expanders — Persistent Backup & Source-Denied Recovery Runbook (`R4-03`)

## 1. Prerequisites
Configure server-only environment variables in `backend/.env` (never expose in frontend or commit to git):

- `BACKUP_DIR`: durable off-bucket path (mounted persistent volume or off-site synced directory; **never** `/tmp` or OS temp dir).
- `BACKUP_ALERT_WEBHOOK_URL`: HTTPS webhook notified on any incomplete/failed backup run.
- `BACKUP_RETENTION_DAYS`: minimum age in days before pruning old complete snapshots (default `30`).
- `BACKUP_RETENTION_MIN_COMPLETE`: minimum number of latest verified complete snapshots always retained (default `3`).
- Primary read source: `DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_STORAGE_PUBLIC_BUCKET`, `SUPABASE_STORAGE_PRIVATE_BUCKET`.

## 2. Schedule & Manual Runs (`T03A`)
Recommended schedule:
- Daily cron: `0 2 * * * cd /app/backend && npm run backup:run`
- Manual run immediately before any large CMS import or migration.

What `npm run backup:run` guarantees:
1. Acquires an exclusive lock (`<BACKUP_DIR>/backup.lock`) to prevent overlapping runs.
2. Pins the **active published revision** and **working draft revision** separately when they differ.
3. Deduplicates shared media assets while preserving every owner reference in the manifest.
4. Copies object bytes and verifies read-back **byte size + SHA-256** checksums.
5. Writes a run ledger entry (`<BACKUP_DIR>/runs/<runId>.json`).
6. Updates `<BACKUP_DIR>/latest-verified.json` **only** when the entire cycle is `complete`.
7. Sends an operator alert webhook and exits with code `1` on any incomplete run — **never** retiring prior verified backups.

## 3. Source-Denied Restore Drill (`T03B`)
Prepare an isolated empty recovery database and destination buckets (`TARGET_SUPABASE_URL`, `TARGET_SUPABASE_SERVICE_ROLE_KEY`, `TARGET_SUPABASE_PUBLIC_BUCKET`, `TARGET_SUPABASE_PRIVATE_BUCKET`) with **no access to the primary source bucket**.

1. Inspect `<BACKUP_DIR>/latest-verified.json` and choose `<runId>`.
2. Run zero-write preflight checksum verification:
   ```bash
   cd backend
   npm run backup:restore -- --run <runId> --dry-run
   ```
   Confirm `"ok": true` and `"failures": []`.
3. Execute restoration into the isolated destination (always creates a **separate `DRAFT` revision**; live published pointer stays untouched):
   ```bash
   cd backend
   npm run backup:restore -- --run <runId> --apply --author-id <ADMIN_USER_ID>
   ```
4. Open the created `DRAFT` revision in a clean browser/device and verify:
   - Cloud-only images load with matching SHA-256 checksums.
   - Shared assets referenced by multiple records map to one restored object with all references intact.
   - `PUBLIC` vs `PRIVATE` visibility settings match the manifest.
   - Published site (`activeRevisionId`) remains untouched.
5. Record evidence: `runId`, `createdDraftRevisionId`, `uniqueAssetsRestored`, `referencesRewritten`, `elapsedMs` (RTO), and age of backup (RPO) from `<BACKUP_DIR>/runs/restore-<runId>.json`.

## 4. Handling Incomplete or Corrupted Runs
- If `backup:run` exits `1`, inspect `<BACKUP_DIR>/runs/<runId>.json` and alert webhook payload. Do **not** prune or delete previous verified snapshots.
- If `backup:restore --dry-run` fails, stop immediately — do **not** run `--apply` until selecting a verified run from `latest-verified.json`.
- If a valid restore fails mid-write, reconcile created `restored/<runId>/` objects in the target bucket before retrying.
