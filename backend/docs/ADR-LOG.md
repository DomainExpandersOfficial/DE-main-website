# Architecture Decision Log (ADR)

| ID | Date | Status | Decision | Rationale |
| :--- | :--- | :--- | :--- | :--- |
| ADR-001 | 2027-01-01 | Accepted | Modular TypeScript monolith (`Fastify` + `Zod` + `Prisma` + `PostgreSQL`) under `/api/v1` | Simple to deploy, transactional writes across modules, keeps same-site paths (`/admin`, `/clients`). |
| ADR-002 | 2027-01-01 | Accepted | Single Docker image with two startup commands (API & DB-backed job worker) | Avoids Redis/BullMQ until measured backlog justifies a dedicated queue; prevents email outages from losing leads. |
| ADR-003 | 2027-01-01 | Accepted | 9 least-privilege roles (`owner`, `admin`, `editor`, `sales`, `marketing`, `developer`, `hr`, `finance`, `client`) | Separates publishing, sales, marketing, delivery, HR, billing, and client scopes cleanly. |
| ADR-004 | 2027-01-01 | Accepted | Presigned upload target + backend finalize check (size, MIME, magic bytes, dimensions) | Keeps large files off Fastify while enforcing OWASP content verification before marking assets `READY`. |
| ADR-005 | 2027-01-01 | Accepted | PostgreSQL full-text search first for P4 AI advisor | Delivers grounded retrieval without premature vector DB complexity; `src/utils/advisor.ts` stays as fallback. |
| ADR-006 | 2027-01-01 | Accepted | **Supabase** (Mumbai `ap-south-1`) for PostgreSQL + Auth (`supabaseVerifier.ts`) | Single managed platform for DB + invite-only Auth + MFA; server verifies tokens via `/auth/v1/user` and checks `aal2`/verified factor. |
| ADR-007 | 2027-01-01 | Accepted | **Supabase Storage** (`de-public` / `de-private`) + **Resend** email | Zero extra SDKs (Node `fetch`), strict public/private bucket isolation, Resend `Idempotency-Key` + transient/permanent retry classification. |
