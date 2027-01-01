# Release A — Sixth Audit Rehearsal & Sign-Off Record (`59dcebd`)

- **Candidate commit:** `59dcebd` (`official/main` — `DomainExpandersOfficial/DE-main-website`)
- **Audit reference:** `a7d67eb` (Audit 6 baseline: `75` automated tests)
- **Preserved newer auth work:** `3189a9e` (`POST /api/v1/auth/login` + TOTP MFA + admin login form)
- **Audit 6 fixes included (separate reversible commits):**
  - `a757038` — `R6-01` strict lease expiry (`now < leaseExpiresAt`) inside mutex critical section for `verify`, `renew`, final `latest-verified.json` rename, and bounded deletes
  - `eb51c5f` — `R6-02` strict `latest-verified.json` missing/unreadable/corrupt classification + post-scan revalidation (`0` deletions, `orphan-gc-state.json` untouched)
  - `9af5c38` — `R6-03` pure `targetIdentity.ts` URL/pooler resolver + `validateStagingDestinations()` allowlist preflight before writes
  - `59dcebd` — `R6-04` `recoveryGuard.ts` requiring all 5 explicit `TARGET_*` vars (zero fallback to source), active target-author check, explicit `--allow-in-place` flag, runbook update
- **Release decision:** **HOLD** for real client / production data until the pending external dashboard checks below are signed off.

## 1. Automated & Rehearsal Evidence (`59dcebd`)

| Check | Result | Evidence |
| :--- | :--- | :--- |
| Frontend `npm run verify` | **PASS** | `28/28` unit tests, `tsc --noEmit`, `vite build` (`597ms`) |
| Backend `npm run verify` | **PASS** | `45/45` unit tests (includes `3189a9e` `/auth/login` + `R6-01`–`R6-04`), `tsc --noEmit`, `prisma validate`, `build` |
| Playwright E2E Run 1 | **PASS** | `8/8` (`19.4s`), `RUN1_EXIT=0`, `PORT_4173_AFTER_RUN1=` |
| Playwright E2E Run 2 | **PASS** | `8/8` (`15.5s`), `RUN2_EXIT=0`, `PORT_4173_AFTER_RUN2=` |
| `R6-03` refusal (`verify:staging` missing allowlist) | **PASS** | `STAGING_REFUSAL_EXIT=1` (rejected before Prisma/Storage/Email; zero writes) |
| `R6-04` refusal (`restore --apply` missing `TARGET_*`) | **PASS** | `RESTORE_REFUSAL_EXIT=1` (lists all 5 missing vars; zero fallback to source) |
| Dry-run restore (`2027-01-01T14-34-50-644Z-active-af271c`) | **PASS** | `ok: true`, `failures: []`, `RESTORE_DRY_RUN_EXIT=0` (no target write creds needed) |
| Orphan GC dry-run (`D:\backups\domain-expanders`) | **PASS** | `status: complete`, `dryRun: true`, `retainedSnapshotCount: 2`, `candidateCount: 0`, `deletedKeys: []`, `exit 0` |
| Live staging CRM smoke (prior check) | **PASS** | `DE-7272-582F` submitted via live website form → saved in Postgres → delivered via Resend worker |

*(Total unique automated tests: **81/81 PASS** — `28` frontend + `45` backend + `8` Playwright.)*

## 2. Pending External Sign-Off Items (Launch Blockers)

| Item | Status | Required Action |
| :--- | :--- | :--- |
| **Two-account `aal2` MFA verification** | **PENDING** | Enroll TOTP MFA on `anshulsoni3019@gmail.com` (`owner`) + add a second `editor` account in Supabase Auth; confirm `aal2` access and `aal1` rejection on protected actions, concurrent `Services + FAQ` edit/conflict/reset/publish from a fresh visitor session. |
| **Independent recovery target & alert (`R4-03` / `R6-04`)** | **PENDING** | Provision separate recovery project/buckets (`TARGET_DATABASE_URL`, `TARGET_SUPABASE_*`, Mumbai `ap-south-1`), set `BACKUP_ALERT_WEBHOOK_URL`, enable daily schedule (`npm run backup:run`), upload real cloud-only + shared-twice images, and run `backup:restore --apply` + clean-browser verification. |
| **Retention auto-deletion** | **OFF (by design)** | Keep automated object deletion disabled until operations reviews a real dry-run candidate list and approves the first limited run. |
| **Production email, DB & seeding** | **PENDING** | Provision production DB in Mumbai (`ap-south-1`), verify custom sending domain in Resend, set `SEED_SYNTHETIC_USERS=false` and `NODE_ENV=production`. |
| **Escalation contacts & owners** | **PENDING** | Fill release owner, backup/storage ops, and security contacts in [BACKUP-RECOVERY-RUNBOOK.md](./BACKUP-RECOVERY-RUNBOOK.md). |

## 3. Rollback Note
- Previous compatible commit before Audit 6 fixes: `3189a9e`.
- Roll back only compatible code while leaving unsafe deletion commands disabled; preserve `D:\backups\domain-expanders\latest-verified.json` and verify data before resuming jobs.
