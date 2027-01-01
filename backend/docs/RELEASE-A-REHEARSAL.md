# Release A — Seventh Audit Rehearsal & Sign-Off Record (`29b0a79`)

- **Candidate commit:** `29b0a79` (`official/main` — `DomainExpandersOfficial/DE-main-website`)
- **Audit reference:** `ff68834` (Audit 7 baseline: `81` automated tests, GitHub Actions CI `✓ 2 / 2` green)
- **Preserved prior work:** `3189a9e` (`POST /api/v1/auth/login` + TOTP MFA + admin login form), Audit 6 fixes (`a757038`, `eb51c5f`, `9af5c38`, `59dcebd`), CI fix (`ff68834`)
- **Audit 7 fixes included (separate reversible commits):**
  - `4d5e047` — `R7-01` `PruningInterruption` + two short `withVerifiedBackupLock()` critical sections per eligible snapshot in `cloudBackup.ts` (snapshot removed first, ledger second; stops batch immediately on lease loss/FS error, reports `leftoverLedgerEntry`)
  - `8b823e4` — `R7-02` `ApprovedRecoveryProfile` (`RECOVERY_EXPECTED_*`) in `recoveryGuard.ts` enforcing an independently approved recovery DB + storage pairing profile before opening clients, documented in `.env.example` & `BACKUP-RECOVERY-RUNBOOK.md`
  - `29b0a79` — `R7-03` `restoreRunner.ts` (`executeRestoreWithCapturedBase()`) capturing `startingDraftRevisionId` (or `null` for an empty site) BEFORE any media record or upload, passing that exact base to `importDraftRevision()`, quarantining only run-owned unreferenced media on `draft_conflict`, leaving Draft B and `activeRevisionId` untouched, and never auto-retrying
- **Release decision:** **HOLD** for real client / production data until the pending external dashboard checks below are signed off.

## 1. Automated & Rehearsal Evidence (`29b0a79`)

| Check | Result | Evidence |
| :--- | :--- | :--- |
| Frontend `npm run verify` | **PASS** | `28/28` unit tests (`180ms`), `tsc --noEmit`, `vite build` (`593ms`) |
| Backend `npm run verify` | **PASS** | `47/47` unit tests (`1.24s`; `+2` new Audit 7 tests: `R7-01`, `R7-03`, plus extended `R7-02` pairing matrix inside `recovery.test.mjs`), `tsc --noEmit`, `prisma validate`, `build` |
| Playwright E2E Run 1 | **PASS** | `8/8` (`17.0s`), `RUN1_EXIT=0`, `PORT_4173_AFTER_RUN1=` |
| Playwright E2E Run 2 | **PASS** | `8/8` (`16.7s`), `RUN2_EXIT=0`, `PORT_4173_AFTER_RUN2=` |
| `R6-03` refusal (`verify:staging` missing allowlist) | **PASS** | `STAGING_REFUSAL_EXIT=1` (rejected before Prisma/Storage/Email; zero writes) |
| `R6-04` refusal (`restore --apply` missing `TARGET_*`) | **PASS** | `RESTORE_REFUSAL_EXIT=1` (lists all 5 missing vars; zero fallback to source) |
| `R7-02` refusal (`restore --apply` missing `RECOVERY_EXPECTED_*`) | **PASS** | `R7_02_PROFILE_REFUSAL_EXIT=1` (synthetic `TARGET_*` supplied, rejected before opening DB/storage clients; zero writes) |
| Dry-run restore (`2027-01-01T14-34-50-644Z-active-af271c`) | **PASS** | `mode: "dry-run"`, `snapshotStatus: "complete"`, `verifiedUniqueAssets: 0`, `failures: []`, `ok: true`, `RESTORE_DRY_RUN_EXIT=0` |
| Orphan GC dry-run (`D:\backups\domain-expanders`) | **PASS** | `status: "complete"`, `dryRun: true`, `retainedSnapshotCount: 2`, `candidateCount: 0`, `deletedKeys: []`, `failedKeys: []`, `GC_DRY_RUN_EXIT=0` |
| Live staging CRM smoke (prior check) | **PASS** | `DE-7272-582F` submitted via live website form → saved in Postgres → delivered via Resend worker |

*(Total unique automated tests: **83/83 PASS** — `28` frontend + `47` backend + `8` Playwright. Compared to Audit 7 baseline of `81`, `+2` new test cases: `R7-01` pruning lease-expiry interruption test and `R7-03` pre-upload base-capture conflict test, plus expanded `R7-02` pairing matrix assertions.)*

## 2. Audit 7 Finding Traceability (`R7-01` – `R7-03`)

| Finding | Commit | Verification Result |
| :--- | :--- | :--- |
| **`R7-01`** Pruning lease guard | `4d5e047` | Expired lease stops pruning immediately (with and without replacement owner); healthy retention respected; partial snapshot/ledger state reported cleanly via `leftoverLedgerEntry`. |
| **`R7-02`** Approved recovery pairing | `8b823e4` | Matrix passes: `B+B` allowed; `B+C`, `C+B`, swapped buckets, missing/partial profile, source-equivalent, and unapproved pooler tenant all rejected with zero writes. CLI refusal exit `1` confirmed. |
| **`R7-03`** Pre-upload restore base capture | `29b0a79` | Deterministic test covers Draft `A` → paused upload → Draft `B` save → `draft_conflict` (Draft `B` & `activeRevisionId` preserved, run-owned media quarantined), empty site `null` → first draft created → `draft_conflict`, and clean restore with no concurrent edit. |

## 3. Pending External Sign-Off Items (Launch Blockers)

| Item | Status | Required Action |
| :--- | :--- | :--- |
| **Two-account `aal2` MFA verification** | **PENDING** | Enroll TOTP MFA on `anshulsoni3019@gmail.com` (and promote to `owner` if needed) + add a second `editor` account in Supabase Auth; confirm `aal2` access, `aal1` rejection on protected actions, and concurrent `Services + FAQ` edit/conflict/reset/publish from a fresh visitor session. |
| **Independent recovery target & alert (`R4-03` / `R6-04` / `R7-02`)** | **PENDING** | Provision separate recovery project/buckets in Mumbai (`ap-south-1`), set `TARGET_*` and `RECOVERY_EXPECTED_*`, set `BACKUP_ALERT_WEBHOOK_URL`, schedule daily `npm run backup:run`, upload real cloud-only + shared-twice photos, run `backup:restore --apply` + clean-browser verification. |
| **Retention auto-deletion** | **OFF (by design)** | Keep automated object deletion disabled until operations reviews a real dry-run candidate list and approves the first limited run. |
| **Production email, DB & seeding** | **PENDING** | Provision production DB in Mumbai (`ap-south-1`), verify custom sending domain in Resend, set `SEED_SYNTHETIC_USERS=false` and `NODE_ENV=production`. |
| **Escalation contacts & owners** | **PENDING** | Fill release owner, backup/storage ops, and security contacts in [BACKUP-RECOVERY-RUNBOOK.md](./BACKUP-RECOVERY-RUNBOOK.md). |

## 4. Rollback Note
- Previous compatible commit before Audit 7 fixes: `ff68834`.
- Roll back only compatible code while leaving unsafe deletion and unverified recovery apply commands disabled; preserve `D:\backups\domain-expanders\latest-verified.json` and reconcile run-owned quarantined media before retrying any restore.
