# Domain Glossary

- **Portfolio Project (`portfolio_projects`)**: Public case study showcased on `projects.html`. Completely separate from private client delivery work.
- **Client Project (`client_projects`)**: Private delivery workspace scoped to one `client_org` with weighted milestones, internal tasks, deliverables, and support tickets.
- **Site Revision (`site_revisions`)**: Immutable snapshot of editable website content with a parent revision ID and approval metadata. One active pointer determines what `GET /api/v1/site` serves publicly.
- **Draft vs. Published**: Editors save drafts against `baseRevision` (stale saves return `409`). Only `admin`/`owner` can publish or restore a revision.
- **Lead / Enquiry**: A prospective client submission (`POST /api/v1/leads`) tracked from `New` → `Contacted` → `Meeting scheduled` → `Proposal sent` → `Negotiation` → `Won` / `Lost`, idempotent by `Idempotency-Key` + payload fingerprint.
- **Outbound Click**: Anonymous click on a WhatsApp CTA. Never treated as identity or a confirmed conversation.
- **Job Outbox (`jobs`)**: Database table written in the same transaction as business changes (e.g., lead intake) and claimed by the background worker via `FOR UPDATE SKIP LOCKED`.
- **Minor Currency Units**: Money stored strictly as integers in the smallest unit (e.g., paise for INR). Server computes all totals.
- **Deliverable Version**: Immutable uploaded file attached to a deliverable. Replacing a file never transfers a prior approval to the new version.
