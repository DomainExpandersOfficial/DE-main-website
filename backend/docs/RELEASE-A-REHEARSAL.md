# Release A — Fifth Audit Rehearsal & Sign-Off Record (`54cb507`)

- **Candidate commit:** `54cb507` (`official/main` — `DomainExpandersOfficial/DE-main-website`)
- **Prior baseline:** `b69a878` (Audit 5 baseline: `66` automated tests)
- **Fixes included:**
  - `ced1eb3` — `R5-01` strict normalized reset draft verification + `null` published pointer check + Publish handler guard
  - `e3b38b7` — `R5-02` lease-backed `backup.lock`, heartbeat, atomic expiry takeover, ambiguous-lock & lost-lease alerts
  - `14843b5` — `R5-03` `PENDING` → upload → read-back size+SHA-256 verify → `READY` restore sequence + failure cleanup
  - `9a1c044` — `R5-04` dry-run-default `reclaimUnusedBackupObjects()` with grace period, symlink guard, corrupt-manifest abort, Phase 2 lock
  - `54cb507` — `R5-05` `claimSpecificJobById()`, `validateStagingTarget()`, `maskEmailForLog()`, nonzero exit on `BLOCKED`, `createLeadAtomic` tx timeout (`15s` / `maxWait 10s`), runbook update
- **Release decision:** **HOLD** for real client / production data until the pending external dashboard checks below are signed off.

## 1. Automated & Rehearsal Evidence (`54cb507`)

| Check | Result | Evidence |
| :--- | :--- | :--- |
| Frontend `npm run verify` | **PASS** | `28/28` unit tests, `tsc --noEmit`, `vite build` (`709ms`) |
| Backend `npm run verify` | **PASS** | `39/39` unit tests, `tsc --noEmit`, `prisma validate`, `build` |
| Playwright E2E Run 1 | **PASS** | `8/8` (`55.4s`), `RUN1_EXIT=0`, `PORT_4173_AFTER_RUN1=` |
| Playwright E2E Run 2 | **PASS** | `8/8` (`52.6s`), `RUN2_EXIT=0`, `PORT_4173_AFTER_RUN2=` |
| Real `npm run backup:run` | **PASS** | Run `2027-01-01T14-34-50-644Z-active-af271c` (`rev-1`, `D:\backups\domain-expanders`, `exit 0`) |
| Real `npm run backup:restore --dry-run` | **PASS** | `ok: true`, `failures: []`, `exit 0` |
| Orphan GC dry-run (`reclaimUnusedBackupObjects`) | **PASS** | `status: complete`, `dryRun: true`, `retainedSnapshotCount: 1`, `candidateCount: 0`, `deletedKeys: []` |
| Isolated `verify:staging` (clean, fake email) | **PASS** | Run `t04-2ed75b0c`: `4/4` PASS (`DE-2498-E563`, `***@staging.invalid`, `cleanupOk: true`, `exitCode: 0`) |
| Forced `BLOCKED` `verify:staging` (missing storage env) | **PASS** | Run `t04-b36e6cab`: `4.3-storage: BLOCKED`, `cleanupOk: true`, `BLOCKED_PROCESS_EXIT=1` |
| Controlled live Resend receipt (prior verified run) | **PASS** | Run `t04-7d3fa22d`: `DE-8411-A083`, `providerMessageId: 01a2d181-c3b1-7e7a-b8c3-4e385877e604` |

*(Total unique automated tests: **75/75 PASS** — `28` frontend + `39` backend + `8` Playwright.)*

## 2. Operational Observation (Tokyo Staging Pooler)
- Staging DB (`aws-1-ap-northeast-1.pooler.supabase.com:5432`) showed intermittent multi-second latency & one transient connection drop (`backup:run` retry succeeded, one `503` readiness probe before recovery). Production **must** be provisioned in **Mumbai (`ap-south-1`)** with retry/monitoring enabled.

## 3. Pending External Sign-Off Items (Launch Blockers)

| Item | Status | Required Action |
| :--- | :--- | :--- |
| **`6.2` Real `aal2` MFA 2-account test** | **PENDING** | Create 2 real Supabase Auth users (`owner`/`admin` + `editor`), enroll TOTP MFA on both (currently `0` Auth users), verify `aal2` succeeds and `aal1` is rejected, run concurrent `Services + FAQ` edit/conflict/reset/publish/fresh-visitor check. |
| **`R4-03` Independent backup target & alert** | **PENDING** | Provision separate recovery project/buckets (`TARGET_SUPABASE_*`, Mumbai `ap-south-1`), configure `BACKUP_ALERT_WEBHOOK_URL`, enable daily schedule (`npm run backup:run`), upload real cloud-only + shared-twice images, and run `backup:restore --apply` + clean-browser verification. |
| **Retention auto-deletion** | **OFF (by design)** | Keep automated object deletion disabled until operations reviews a real dry-run candidate list and approves the first limited run. |
| **Production email & seeding** | **PENDING** | Verify custom sending domain in Resend; set `SEED_SYNTHETIC_USERS=false` and `NODE_ENV=production`. |
| **Escalation contacts & owners** | **PENDING** | Fill release owner, backup/storage ops, and security contacts in [BACKUP-RECOVERY-RUNBOOK.md](./BACKUP-RECOVERY-RUNBOOK.md). |

## 4. Rollback Note
- Previous compatible commit before Audit 5 fixes: `b69a878`.
- Keep automated orphan deletion OFF, preserve `D:\backups\domain-expanders\latest-verified.json`, pause imports/resets on regression, and verify data before resuming.
