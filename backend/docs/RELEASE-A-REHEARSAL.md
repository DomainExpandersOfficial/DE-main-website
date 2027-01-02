# Release A — Production Launch Phase 1 Freeze (`218b84d`)

- **Candidate commit:** `218b84d` (`official/main` — `DomainExpandersOfficial/DE-main-website`)
- **Audit reference:** Audit 11 (`218b84d`, **`READY FOR STAGING`**, overall `9.6/10`, readiness `9.3/10`, automated testing `9.9/10`, zero open code defects)
- **Previous compatible release (rollback target):** `a10d9e0`
- **Freeze UTC timestamp:** `2027-01-02T07:52:50Z`
- **Operator:** **Anshul Soni** *(solo operator mode — no secondary on-call yet; `RPO = 24h`, `RTO = 2h`)*
- **Git state at freeze:** `## main...official/main` (clean tracked tree; untracked local `graphify-out/` excluded)
- **Launch decision:** **HOLD** for public traffic & real client data until Phases 2–6 live checks below are completed and signed off.

## 0. Phase 1 Clean Rebuild & Baseline (`218b84d`)

| Check | Result | Evidence |
| :--- | :--- | :--- |
| Backend `npm ci` + `prisma:generate` | **PASS** | `123` packages installed; Prisma Client `v6.19.3` generated (`142ms`). *Note: `npm audit` reported `9` advisories (`3` moderate, `6` high) — review separately; do not run `--force` blindly before launch.* |
| Backend `npm run verify` | **PASS** | `50/50` unit tests (`2.89s`), `tsc --noEmit`, `prisma validate`, `tsc` build (`BACKEND_VERIFY_EXIT=0`) |
| Frontend `npm ci` | **PASS** | `19` packages installed (`8s`), **`0` vulnerabilities** |
| Frontend `npm run verify` | **PASS** | `28/28` unit tests (`264ms`), `tsc --noEmit`, `vite build` (`1.24s`) |
| Playwright E2E (`npm run test:e2e`) | **PASS** | `14/14` (`28.4s`, `E2E_EXIT=0`, `PORT_4173=` free — `8` core + `4` `R9-01` + `2` `R10-01`) |
| **Total baseline accounted for** | **92 / 92 PASS** | Zero skipped, zero failed (`28` FE + `50` BE + `14` Playwright) |

### Phase Gate Status (Launch Plan `218b84d`)

| Phase | Status | Blocking Condition / Next Action |
| :--- | :--- | :--- |
| **Phase 1 — Candidate freeze & rebuild** | **PASS (Closed)** | Rebuild `92/92` green; solo-operator details (`Anshul Soni`, `RPO = 24h`, `RTO = 2h`) recorded in [BACKUP-RECOVERY-RUNBOOK.md](./BACKUP-RECOVERY-RUNBOOK.md). |
| **Phase 2 — Production setup (no traffic)** | **PENDING** | Provision dedicated Mumbai (`ap-south-1`) prod Supabase project & buckets, run `prisma:migrate:deploy`, set `NODE_ENV=production` / `SEED_SYNTHETIC_USERS=false` / `ALLOWED_ORIGINS`, deploy API+worker privately, probe `/api/v1/health/ready`. |
| **Phase 3 — Live 2-account MFA & CMS** | **PENDING** | Profile A `anshulsoni3019@gmail.com` (`owner`, TOTP MFA verified in staging). Add **2nd real `editor` account** in Supabase Auth and rehearse `aal1` deny / `aal2` allow, live `R9-01`/`R10-01`, concurrent `Services + FAQ` edit/conflict/reset/publish. |
| **Phase 4 — Leads, jobs & Resend domain** | **PENDING** | Configure `STAGING_EXPECTED_*`, run no-send `verify:staging`, verify custom Resend domain DNS, run one approved real-inbox test + cleanup. |
| **Phase 5A — Backup schedule & alerts** | **PENDING** | Configure persistent `BACKUP_DIR`, daily `0 2 * * *` cron, `BACKUP_ALERT_WEBHOOK_URL`, create cloud-only + shared-twice staging images, prove missing-object alert delivery. Auto orphan deletion remains **OFF**. |
| **Phase 5B — Independent recovery drill** | **PENDING** | Provision empty Mumbai (`ap-south-1`) recovery project & buckets (`TARGET_*` + `RECOVERY_EXPECTED_*`), run `--dry-run` → `--apply`, verify clean-browser content/hashes/shared refs and untouched source. |
| **Phase 6 — Cutover, smoke & rollback** | **PENDING** | Execute only after Phases 1–5B pass; monitor at `15m`, `1h`, and next daily backup; record final `GO` or `HOLD`. |

---

# Prior Record — Eighth Audit Rehearsal & Sign-Off (`e1bf030`)

- **Candidate commit:** `e1bf030` (`official/main` — `DomainExpandersOfficial/DE-main-website`)
- **Audit reference:** `fac8544` (Audit 8 baseline: `83` automated tests, overall `9.3/10`, readiness `9.0/10`)
- **Audit 8 fixes included (separate reversible commits):**
  - `45767f1` — `R8-01` strict `parseStrictIsoTimestampMs()` validation before sorting, selecting protected runs, or deleting any file in `cloudBackup.ts`; aborts entire pruning pass with `status: 'incomplete'`, `pruningInterruption.reason: 'invalid_timestamp'`, `invalidRunIds`, and `prunedRunIds: []` (CLI exit `1`) while preserving all historical snapshots/ledgers and the newly published verified index
  - `e1bf030` — `R8-02` shared `quarantineMedia()` helper in `restoreRunner.ts` tracking confirmed `quarantinedMediaIds` (only when `updateMediaStatus` returns matching `id` + `status: 'QUARANTINED'`, deduplicated) separately from `quarantineFailures` on both `media_restore_failed` and `draft_conflict` paths
- **Release decision:** **HOLD** for real client / production data until the pending external dashboard checks below are signed off.

## 1. Automated & Rehearsal Evidence (`e1bf030`)

| Check | Result | Evidence |
| :--- | :--- | :--- |
| Frontend `npm run verify` | **PASS** | `28/28` unit tests (`195ms`), `tsc --noEmit`, `vite build` (`544ms`) |
| Backend `npm run verify` | **PASS** | `50/50` locally (`3.50s`, includes `+1` uncommitted local MFA enroll/verify test) / **`49/49` committed** on `e1bf030` (`+2` vs Audit 8 baseline `47`: `R8-01` + `R8-02`), `tsc --noEmit`, `prisma validate`, `build` |
| Playwright E2E Run 1 | **PASS** | `8/8` (`19.4s`), `RUN1_EXIT=0`, `PORT_4173_AFTER_RUN1=` |
| Playwright E2E Run 2 | **PASS** | `8/8` (`14.4s`), `RUN2_EXIT=0`, `PORT_4173_AFTER_RUN2=` |
| Combined disposable rehearsal (`R8-01` + `R8-02`) | **PASS** | Invalid `finishedAt` halted pruning (`status: 'incomplete'`, `reason: 'invalid_timestamp'`, `invalidRunIds: ['hist-invalid']`, `pruned: []`, `histSurvives: true`) → forced upload failure reported `quarantinedMediaIds: ['dst-1']`, `quarantineFailures: []`, DB row `QUARANTINED` → repaired fixture pruned `['hist-invalid']` → clean restore succeeded (`createdDraftRevisionId: 'd2'`, media `READY`) |

*(Committed unique automated tests on `e1bf030`: **85/85 PASS** — `28` frontend + `49` backend + `8` Playwright, `+2` over Audit 8 baseline `83`. Local workspace also passed `86/86` with the uncommitted MFA enrollment test.)*

## 2. Audit 8 Finding Traceability (`R8-01` – `R8-02`)

| Finding | Commit | Verification Result |
| :--- | :--- | :--- |
| **`R8-01`** Invalid date pruning guard | `45767f1` | Reproduced before fix (`Case A (missing): actual 'complete', expected 'incomplete'`). Verified Cases A–D: missing, `null`, blank, non-string, `invalid-date`, impossible calendar date (`2026-02-30`), invalid-first/last ordering, cutoff `-1ms / = / +1ms` boundaries, repair rerun + no-op second pass. Zero deletions on invalid metadata. |
| **`R8-02`** Quarantine failure report | `e1bf030` | Reproduced before fix (`actual: [], expected: ['dest-m-1']`). Verified Cases A–D: single failed upload (`target_upload_failed`), mixed batch excluding `READY`, `null`/thrown/mismatched status updates, and mixed update failure (1 fails, 2 succeed). |

## 3. Live Staging & External Sign-Off Items

| Item | Status | Notes / Required Action |
| :--- | :--- | :--- |
| **Owner TOTP MFA (`anshulsoni3019@gmail.com`)** | **DONE (staging)** | Real verified TOTP factor enrolled in Supabase Auth (`status: 'verified'`), `mfaEnabled: true`, promoted to `roles: ['owner']` in staging Postgres. *(UI/route enrollment endpoints are currently local uncommitted files pending separate commit review.)* |
| **Two-account `aal2` MFA test** | **PENDING** | Add a second `editor` account in Supabase Auth and rehearse live concurrent `Services + FAQ` edit/conflict/reset/publish across two real sessions. |
| **Independent recovery target & alert (`R4-03` / `R6-04` / `R7-02`)** | **PENDING** | Provision separate recovery project/buckets in Mumbai (`ap-south-1`), set `TARGET_*` and `RECOVERY_EXPECTED_*`, set `BACKUP_ALERT_WEBHOOK_URL`, schedule daily `npm run backup:run`, upload real cloud-only + shared-twice photos, run `backup:restore --apply` + clean-browser verification. |
| **Retention auto-deletion** | **OFF (by design)** | Keep automated object deletion disabled until operations reviews a real dry-run candidate list and approves the first limited run. |
| **Production email, DB & seeding** | **PENDING** | Provision production DB in Mumbai (`ap-south-1`), verify custom sending domain in Resend, set `SEED_SYNTHETIC_USERS=false` and `NODE_ENV=production`. |
| **Escalation contacts & owners** | **PENDING** | Fill release owner, backup/storage ops, and security contacts in [BACKUP-RECOVERY-RUNBOOK.md](./BACKUP-RECOVERY-RUNBOOK.md). |

## 4. Rollback Note
- Previous compatible commit before Audit 8 fixes: `fac8544`.
- If unexpected deletion occurs, stop scheduled pruning immediately, preserve run ledgers and `latest-verified.json`, and reconcile from an independent verified backup.
- If quarantine reporting regresses, pause restore retries and reconcile every run-owned media record against target storage before reverting only the affected commit with unsafe operations disabled.
