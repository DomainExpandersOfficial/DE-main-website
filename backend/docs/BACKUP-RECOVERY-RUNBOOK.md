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

## 3. Source-Denied Restore Drill (`T03B`, `R6-04`, `R7-02`)
Prepare an isolated empty recovery database and destination buckets with **no access to the primary source bucket**. Set **all five** explicit recovery target variables **and** the separately approved recovery pairing profile (`RECOVERY_EXPECTED_*`):
- Target inputs: `TARGET_DATABASE_URL`, `TARGET_SUPABASE_URL`, `TARGET_SUPABASE_SERVICE_ROLE_KEY`, `TARGET_SUPABASE_PUBLIC_BUCKET`, `TARGET_SUPABASE_PRIVATE_BUCKET`
- Approved pairing profile: `RECOVERY_EXPECTED_DB_HOST`, `RECOVERY_EXPECTED_DB_NAME`, `RECOVERY_EXPECTED_DB_TENANT_REF`, `RECOVERY_EXPECTED_SUPABASE_REF`, `RECOVERY_EXPECTED_PUBLIC_BUCKET`, `RECOVERY_EXPECTED_PRIVATE_BUCKET`

`backup:restore --apply` **never** falls back to source `DATABASE_URL` or `SUPABASE_*`, and rejects unapproved pairings (`B+C`, `C+B`, swapped buckets, missing profile) **before** creating Prisma or storage clients. Intentional in-place recovery requires passing `--allow-in-place` explicitly (and verifies target matches source identity). Before any media record or upload is created, the target author is checked for `ACTIVE` status in `TARGET_DATABASE_URL`.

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

## 4. Handling Incomplete, Corrupted, or Locked Runs (`R5-02`, `R5-03`, `R8-01`, `R8-02`)
- If `backup:run` exits `1`, inspect `<BACKUP_DIR>/runs/<runId>.json`, `<BACKUP_DIR>/lock-state.json`, and alert webhook payload. Do **not** prune or delete previous verified snapshots.
- **Invalid completion timestamps (`R8-01`):**
  - Before sorting, choosing protected runs, or deleting any file, retention validates every `complete` record's `finishedAt` with strict ISO-8601 parsing (rejects missing, `null`, blank, non-string, malformed, and impossible calendar dates like `2026-02-30`).
  - If any record is invalid, pruning stops immediately with `status: 'incomplete'`, `pruningInterruption.reason: 'invalid_timestamp'`, `invalidRunIds`, and `prunedRunIds: []` (CLI exits `1`). Preserve all snapshots and ledger files until the affected ledger record is repaired from reliable evidence — if a date cannot be reconstructed, keep pruning paused.
- **Lock recovery (`backup.lock`):**
  - Active locks record `{ ownerToken, host, pid, cycleId, purpose, acquiredAt, heartbeatAt, leaseExpiresAt }`. Long runs renew their lease via heartbeat (`30s`).
  - Expired leases are reclaimed atomically with owner verification; a resumed old owner that lost its lease returns `lease_lost` and **cannot** publish `latest-verified.json` or release the new owner's lock.
  - **Legacy or malformed locks** (missing `ownerToken` / `leaseExpiresAt`) emit `backup.lock_ambiguous` and return `skipped_locked` — **never** blindly delete them until operations confirms no writer is active.
  - Repeated skips emit `backup.repeated_skips` alerts.
- **Verified restore (`PENDING → verify → READY`):**
  - `backup:restore --apply` creates `PENDING` media records, uploads to run-specific keys, reads bytes back to verify exact byte count + SHA-256 checksum, and marks `READY` **only** after verification passes.
  - On upload/read-back/DB failure, staged objects are deleted, media rows are marked `QUARANTINED`, and no draft replaces the prior revision.
  - **`R8-02` quarantine reconciliation:** Failure reports emit `quarantinedMediaIds` (only destination IDs whose `updateMediaStatus` returned `id` match + `status: 'QUARANTINED'`, deduplicated) separately from `quarantineFailures` (`null`, mismatched row, or thrown error). Reconcile any entry in `quarantineFailures` against target DB rows before retrying a restore.
- If `backup:restore --dry-run` fails, stop immediately — do **not** run `--apply` until selecting a verified run from `latest-verified.json`.

## 5. Orphan Media Reclamation & Retention Controls (`R5-04`)
- Automated object deletion remains **OFF** during scheduled backups until operations reviews a dry-run candidate list and approves the first limited run.
- `reclaimUnusedBackupObjects()` defaults to `dryRun: true`, coordinates with the same `backup.lock` (`purpose: 'retention'`), aborts on any unreadable/missing/corrupt manifest, rejects symlinks and paths outside `<BACKUP_DIR>/objects/`, enforces `gracePeriodMs` (default `7` days since `firstSeenUnusedAt` in `orphan-gc-state.json`), and deletes in bounded batches after refreshing the retained set.

## 6. Escalation Contacts, Stop Conditions & Targets
> **Operating mode:** Solo operator mode (**Anshul Soni**) — no secondary on-call assigned yet. Personal email is intentionally omitted from this repository; update this section before onboarding additional staff.

- Release decision maker / primary on-call *(authority to pause traffic & approve GO/HOLD)*: **Anshul Soni** *(solo operator)*
- Backup & storage operator *(authority to run/pause backup & restore drills)*: **Anshul Soni** *(solo operator)*
- Security / auth contact *(`aal2` MFA, account suspension & webhook alerts)*: **Anshul Soni** *(solo operator)*
- QA tester *(second-account staging MFA & smoke verification)*: **Anshul Soni** *(using a separate second `editor` account/browser profile in Phase 3)*
- Target **RPO** (acceptable data loss): **`24h`** *(daily scheduled backup)*
- Target **RTO** (acceptable recovery time): **`2h`** *(restore & verify drill target)*
- Immediate **stop conditions** (pause traffic / disable sends / halt pruning): identity mismatch, lost write, persistent `503` readiness failure, wrong-recipient mail, or invalid retention timestamp (`R8-01`).

## 7. Environment Separation Inventory (Redacted Aliases Only)
Never place passwords, tokens, connection strings, QR codes, or manual MFA keys in this table.

| Environment | Purpose | DB / Storage Region | Supabase Ref / Bucket Aliases | Hostname & Email Destination | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`staging`** | Synthetic edits, 2-account MFA, backup/email drills | Tokyo (`ap-northeast-1`) | `bnestkxmtrhiqbvblbbz` (`de-public`, `de-private`) | Local/staging web host; approved test inbox only | **Active (staging)** |
| **`recovery`** | Independent source-denied restore drill (`R6-04` / `R7-02`) | Mumbai (`ap-south-1`) | _(provision separate project & `TARGET_*` + `RECOVERY_EXPECTED_*` aliases)_ | Separate recovery preview host; no source URLs | **PENDING** |
| **`production`** | Live public traffic & final smoke checks | Mumbai (`ap-south-1`) | _(provision dedicated prod project & buckets)_ | Production HTTPS domain; verified custom Resend sender | **PENDING** |
