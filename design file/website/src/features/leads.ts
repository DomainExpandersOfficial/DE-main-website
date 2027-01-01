import { ApiError, apiRequest } from '../utils/api';
import {
  buildLeadPatchPayload,
  describeOwnerState,
  resolveAssigneeSelectOptions,
  type AssigneeDirectoryState,
  type AssigneeOption,
} from '../utils/leadOwnership';
import { escapeHtml, showToast } from '../utils/ui';

type LeadStage =
  | 'NEW'
  | 'CONTACTED'
  | 'MEETING_SCHEDULED'
  | 'PROPOSAL_SENT'
  | 'NEGOTIATION'
  | 'WON'
  | 'LOST';

interface LeadRow {
  id: string;
  reference: string;
  version: number;
  name: string;
  contactMethod: 'EMAIL' | 'PHONE' | 'WHATSAPP';
  contactValue: string;
  serviceId: string | null;
  company: string | null;
  budgetRange: string | null;
  targetDate: string | null;
  referenceUrl: string | null;
  brief: string;
  source: string;
  stage: LeadStage;
  lostReason: string | null;
  ownerUserId: string | null;
  nextAction: string | null;
  nextFollowUpAt: string | null;
  firstHumanReplyAt: string | null;
  meetingAt: string | null;
  meetingTimezone: string | null;
  convertedClientOrgId: string | null;
  convertedProjectBriefId: string | null;
  createdAt: string;
}

interface LeadDetail {
  lead: LeadRow;
  notes: { id: string; authorUserId: string; body: string; createdAt: string }[];
  followUps: { id: string; ownerUserId: string; dueAt: string; note: string; completedAt: string | null }[];
  events: { id: string; eventType: string; fromStage: LeadStage | null; toStage: LeadStage | null; createdAt: string }[];
}

interface LeadMetrics {
  cohortTotal: number;
  wonCount: number;
  lostCount: number;
  openCount: number;
  conversionRate: number;
  avgFirstResponseMinutes: number | null;
}

interface JobSummary {
  id: string;
  type: string;
  status: 'PENDING' | 'PROCESSING' | 'SUCCEEDED' | 'FAILED' | 'DEAD';
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  createdAt: string;
}

const STAGES: LeadStage[] = [
  'NEW',
  'CONTACTED',
  'MEETING_SCHEDULED',
  'PROPOSAL_SENT',
  'NEGOTIATION',
  'WON',
  'LOST',
];

export interface LeadsInboxHandle {
  open(canWrite: boolean, canConvert: boolean, currentUserId: string, isManager?: boolean): void;
}

/**
 * Self-contained Admin Sales Inbox UI (Phase A3 / BUG-07).
 * Uses existing /api/v1/admin/leads* and /api/v1/admin/jobs endpoints.
 * Cancels obsolete search requests, handles 409 conflicts preserving drafts, and avoids logging PII.
 */
export function createLeadsInbox(mountEl: HTMLElement): LeadsInboxHandle {
  let leads: LeadRow[] = [];
  let nextCursor: string | null = null;
  let selectedLeadId: string | null = null;
  let selectedDetail: LeadDetail | null = null;
  let search = '';
  let stageFilter = '';
  let overdueOnly = false;
  let canWrite = false;
  let canConvert = false;
  let isManager = false;
  let currentUserId = '';
  let assignees: AssigneeOption[] = [];
  let assigneesState: AssigneeDirectoryState = 'loading';
  let assigneesRequestSeq = 0;
  let detailRequestSeq = 0;
  let ownerChanged = false;
  let pendingSelectedOwnerId: string | null = null;
  let listController: AbortController | null = null;
  let detailController: AbortController | null = null;
  let showJobs = false;
  let jobs: JobSummary[] = [];
  let metrics: LeadMetrics | null = null;
  let mounted = false;

  function renderShell(): void {
    if (mounted) return;
    mounted = true;
    mountEl.innerHTML = `
      <div style="display:grid;gap:16px;">
        <div id="leadsMetricsBar" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;"></div>

        <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
          <input id="leadsSearchInput" type="search" placeholder="Search name, ref, company…" style="flex:1;min-width:200px;padding:8px 12px;border:1px solid #cfd9d3;border-radius:8px;font:inherit;background:#fff;" />
          <select id="leadsStageFilter" style="padding:8px 10px;border:1px solid #cfd9d3;border-radius:8px;font:inherit;background:#fff;">
            <option value="">All stages</option>
            ${STAGES.map((s) => `<option value="${s}">${s.replace(/_/g, ' ')}</option>`).join('')}
          </select>
          <label style="display:inline-flex;align-items:center;gap:6px;font-size:13px;cursor:pointer;">
            <input id="leadsOverdueToggle" type="checkbox" /> Overdue
          </label>
          <button type="button" id="leadsToggleJobsBtn" class="btn btn-sm admin-btn-outline">Notification Jobs</button>
          <button type="button" id="leadsRefreshBtn" class="btn btn-sm admin-btn-outline">Refresh</button>
        </div>

        <div id="leadsJobsPanel" hidden style="padding:12px;border:1px solid #d5e2db;border-radius:10px;background:#fff;"></div>

        <div id="leadsStatusBanner" hidden role="status" style="padding:12px 14px;border-radius:10px;border:1px solid #d5e2db;background:#f4faf6;font-size:13px;"></div>

        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:16px;align-items:start;">
          <div style="display:grid;gap:8px;">
            <div id="leadsList" style="display:grid;gap:8px;"></div>
            <button type="button" id="leadsLoadMoreBtn" class="btn btn-sm admin-btn-outline" hidden>Load More</button>
          </div>
          <div id="leadsDetailPanel" style="padding:16px;border:1px solid #d5e2db;border-radius:12px;background:#fff;min-height:220px;">
            <p style="margin:0;color:#5a6a62;font-size:13px;">Select an enquiry to view details, notes, meetings, and actions.</p>
          </div>
        </div>
      </div>
    `;

    const searchInput = mountEl.querySelector<HTMLInputElement>('#leadsSearchInput')!;
    const stageSelect = mountEl.querySelector<HTMLSelectElement>('#leadsStageFilter')!;
    const overdueToggle = mountEl.querySelector<HTMLInputElement>('#leadsOverdueToggle')!;

    let debounceTimer = 0;
    searchInput.addEventListener('input', () => {
      window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        search = searchInput.value.trim();
        void loadLeads(true);
      }, 220);
    });

    stageSelect.addEventListener('change', () => {
      stageFilter = stageSelect.value;
      void loadLeads(true);
    });

    overdueToggle.addEventListener('change', () => {
      overdueOnly = overdueToggle.checked;
      void loadLeads(true);
    });

    mountEl.querySelector('#leadsRefreshBtn')?.addEventListener('click', () => {
      void Promise.all([loadMetrics(), loadLeads(true), showJobs ? loadJobs() : Promise.resolve()]);
      if (selectedLeadId) void loadDetail(selectedLeadId);
    });

    mountEl.querySelector('#leadsToggleJobsBtn')?.addEventListener('click', () => {
      showJobs = !showJobs;
      const panel = mountEl.querySelector<HTMLElement>('#leadsJobsPanel')!;
      panel.hidden = !showJobs;
      if (showJobs) void loadJobs();
    });

    mountEl.querySelector('#leadsLoadMoreBtn')?.addEventListener('click', () => {
      if (nextCursor) void loadLeads(false);
    });
  }

  function setBanner(kind: 'info' | 'error' | null, message: string, showRetry = false): void {
    const el = mountEl.querySelector<HTMLElement>('#leadsStatusBanner');
    if (!el) return;
    if (!kind) {
      el.hidden = true;
      el.innerHTML = '';
      return;
    }
    el.hidden = false;
    el.style.background = kind === 'error' ? '#fef3f2' : '#f4faf6';
    el.style.borderColor = kind === 'error' ? '#fecdca' : '#cde4d6';
    el.style.color = kind === 'error' ? '#b42318' : '#1c2a23';
    el.innerHTML =
      escapeHtml(message) +
      (showRetry
        ? ` <button type="button" id="leadsRetryBtn" class="btn btn-sm admin-btn-outline" style="margin-left:8px;">Retry</button>`
        : '');
    el.querySelector('#leadsRetryBtn')?.addEventListener('click', () => {
      void Promise.all([loadMetrics(), loadLeads(true)]);
    });
  }

  function renderMetrics(): void {
    const bar = mountEl.querySelector<HTMLElement>('#leadsMetricsBar');
    if (!bar) return;
    if (!metrics) {
      bar.innerHTML = '';
      return;
    }
    const card = (label: string, value: string) =>
      `<div style="padding:10px 12px;border:1px solid #d5e2db;border-radius:10px;background:#fff;">
        <div style="font-size:11px;letter-spacing:.08em;color:#5a6a62;font-weight:700;">${escapeHtml(label)}</div>
        <div style="font-size:20px;font-weight:700;margin-top:2px;">${escapeHtml(value)}</div>
      </div>`;
    bar.innerHTML = [
      card('COHORT LEADS', String(metrics.cohortTotal)),
      card('OPEN', String(metrics.openCount)),
      card('WON', String(metrics.wonCount)),
      card('CONVERSION', `${Math.round(metrics.conversionRate * 100)}%`),
      card('AVG 1ST REPLY', metrics.avgFirstResponseMinutes === null ? '—' : `${metrics.avgFirstResponseMinutes}m`),
    ].join('');
  }

  function renderJobs(): void {
    const panel = mountEl.querySelector<HTMLElement>('#leadsJobsPanel');
    if (!panel || !showJobs) return;
    if (jobs.length === 0) {
      panel.innerHTML = `<p style="margin:0;font-size:13px;color:#5a6a62;">No background notification jobs recorded.</p>`;
      return;
    }
    panel.innerHTML = `
      <strong style="font-size:13px;">Notification &amp; Background Queue (${jobs.length})</strong>
      <div style="display:grid;gap:6px;margin-top:8px;max-height:200px;overflow:auto;">
        ${jobs
          .map(
            (j) => `<div style="display:flex;justify-content:space-between;gap:8px;font-size:12px;padding:6px 8px;border:1px solid #e6eee9;border-radius:6px;">
              <span><strong>${escapeHtml(j.type)}</strong> · attempts ${j.attempts}/${j.maxAttempts}${j.lastError ? ` · <span style="color:#b42318;">${escapeHtml(j.lastError)}</span>` : ''}</span>
              <span style="font-weight:700;color:${j.status === 'DEAD' || j.status === 'FAILED' ? '#b42318' : j.status === 'SUCCEEDED' ? '#067647' : '#93370d'};">${escapeHtml(j.status)}</span>
            </div>`
          )
          .join('')}
      </div>
    `;
  }

  function renderList(): void {
    const listEl = mountEl.querySelector<HTMLElement>('#leadsList');
    const moreBtn = mountEl.querySelector<HTMLButtonElement>('#leadsLoadMoreBtn');
    if (!listEl || !moreBtn) return;

    moreBtn.hidden = !nextCursor;

    if (leads.length === 0) {
      const hasFilters = Boolean(search || stageFilter || overdueOnly);
      listEl.innerHTML = `<div style="padding:18px;border:1px dashed #cfd9d3;border-radius:10px;background:#fff;font-size:13px;color:#5a6a62;">
        ${hasFilters ? 'No enquiries match the active filters.' : 'No enquiries have been submitted yet.'}
      </div>`;
      return;
    }

    listEl.innerHTML = leads
      .map((l) => {
        const active = l.id === selectedLeadId;
        return `
          <button type="button" data-lead-id="${escapeHtml(l.id)}" style="text-align:left;width:100%;padding:12px;border:1px solid ${active ? '#2a5f4a' : '#d5e2db'};border-radius:10px;background:${active ? '#f4faf6' : '#fff'};cursor:pointer;display:grid;gap:4px;">
            <div style="display:flex;justify-content:space-between;gap:8px;align-items:center;">
              <strong style="font-size:14px;">${escapeHtml(l.name)}</strong>
              <span style="font-size:11px;font-weight:700;color:#2a5f4a;">${escapeHtml(l.reference)}</span>
            </div>
            <div style="font-size:12px;color:#4a5a52;">
              ${escapeHtml(l.stage.replace(/_/g, ' '))} · ${escapeHtml(l.serviceId ?? 'unspecified')} · ${escapeHtml(ownerLabel(l.ownerUserId))}
            </div>
            ${l.nextAction ? `<div style="font-size:12px;color:#667085;">Next: ${escapeHtml(l.nextAction)}</div>` : ''}
          </button>
        `;
      })
      .join('');

    listEl.querySelectorAll<HTMLButtonElement>('[data-lead-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.leadId;
        if (!id) return;
        selectedLeadId = id;
        renderList();
        void loadDetail(id);
      });
    });
  }

  function ownerLabel(ownerId: string | null): string {
    if (!ownerId) return 'Unassigned';
    const hit = assignees.find((a) => a.id === ownerId);
    if (hit) return hit.displayName;
    if (assigneesState === 'failed' || assigneesState === 'loading') return 'Assigned (current)';
    return 'Assigned (no longer selectable)';
  }

  function renderAssigneeSelectHtml(selectedId: string | null): {
    html: string;
    disabled: boolean;
    note: string;
  } {
    const view = resolveAssigneeSelectOptions({
      assignees,
      directoryState: assigneesState,
      isManager,
      currentUserId,
      selectedOwnerId: selectedId,
    });
    const html = view.options
      .map(
        (o) =>
          `<option value="${escapeHtml(o.value)}" ${o.selected ? 'selected' : ''}>${escapeHtml(o.label)}</option>`
      )
      .join('');
    return {
      html,
      disabled: view.disabled,
      note: describeOwnerState(assigneesState, selectedId, view.staleOwner),
    };
  }

  // Updates ONLY the owner selector & status note in place so a late directory response
  // never wipes unsaved edits in stage, nextAction, or lostReason (R3-04, 3B, 3D).
  function syncOwnerControlsInPlace(): void {
    if (!selectedDetail) return;
    const panel = mountEl.querySelector<HTMLElement>('#leadsDetailPanel');
    if (!panel) return;
    const lead = selectedDetail.lead;
    const activeOwnerId = ownerChanged ? pendingSelectedOwnerId : lead.ownerUserId;
    const ownerView = renderAssigneeSelectHtml(activeOwnerId);

    const ownerSel = panel.querySelector<HTMLSelectElement>('#leadOwnerSelect');
    if (ownerSel) {
      ownerSel.innerHTML = ownerView.html;
      ownerSel.disabled = ownerView.disabled;
    }
    const noteWrap = panel.querySelector<HTMLElement>('#leadOwnerDirectoryNote');
    if (noteWrap) {
      const retryBtn =
        assigneesState === 'failed'
          ? ` <button type="button" id="retryAssigneesBtn" class="btn btn-sm admin-btn-outline" style="padding:2px 8px;margin-left:6px;">Retry</button>`
          : '';
      noteWrap.hidden = !ownerView.note && assigneesState !== 'failed';
      noteWrap.innerHTML = `${escapeHtml(ownerView.note)}${retryBtn}`;
      noteWrap.querySelector<HTMLButtonElement>('#retryAssigneesBtn')?.addEventListener('click', () => {
        void loadAssignees();
      });
    }
    const fuSel = panel.querySelector<HTMLSelectElement>('#leadFollowUpOwnerSelect');
    if (fuSel) {
      const fuView = renderAssigneeSelectHtml(currentUserId);
      fuSel.innerHTML = fuView.html;
      fuSel.disabled = fuView.disabled;
    }
  }

  function renderDetail(): void {
    const panel = mountEl.querySelector<HTMLElement>('#leadsDetailPanel');
    if (!panel) return;
    if (!selectedDetail) {
      panel.innerHTML = `<p style="margin:0;color:#5a6a62;font-size:13px;">Select an enquiry to view details, notes, meetings, and actions.</p>`;
      return;
    }

    const { lead, notes, followUps, events } = selectedDetail;
    const isConverted = Boolean(lead.convertedClientOrgId && lead.convertedProjectBriefId);
    const ownerView = renderAssigneeSelectHtml(lead.ownerUserId);
    const fuOwnerView = renderAssigneeSelectHtml(currentUserId);
    const ownerRetryBtn =
      assigneesState === 'failed'
        ? ` <button type="button" id="retryAssigneesBtn" class="btn btn-sm admin-btn-outline" style="padding:2px 8px;margin-left:6px;">Retry</button>`
        : '';

    panel.innerHTML = `
      <div style="display:grid;gap:14px;">
        <div style="display:flex;justify-content:space-between;gap:8px;align-items:start;">
          <div>
            <div style="font-size:11px;font-weight:700;letter-spacing:.08em;color:#2a5f4a;">${escapeHtml(lead.reference)} · v${lead.version}</div>
            <h2 style="margin:2px 0 0;font-size:19px;">${escapeHtml(lead.name)}</h2>
            <p style="margin:2px 0 0;font-size:13px;color:#4a5a52;">${escapeHtml(lead.contactMethod)}: ${escapeHtml(lead.contactValue)}${lead.company ? ` · ${escapeHtml(lead.company)}` : ''}</p>
          </div>
          ${isConverted ? `<span style="font-size:11px;font-weight:700;padding:4px 8px;border-radius:999px;background:#ecfdf3;color:#067647;">CONVERTED</span>` : ''}
        </div>

        <p style="margin:0;padding:10px 12px;border-radius:8px;background:#f7faf8;font-size:13px;line-height:1.5;white-space:pre-wrap;">${escapeHtml(lead.brief)}</p>

        ${lead.meetingAt ? `<div style="font-size:12px;color:#1c2a23;"><strong>Meeting:</strong> ${escapeHtml(new Date(lead.meetingAt).toISOString())} (${escapeHtml(lead.meetingTimezone ?? 'UTC')})</div>` : ''}

        ${canWrite ? `
          <form id="leadUpdateForm" style="display:grid;gap:8px;padding-top:8px;border-top:1px solid #e6eee9;">
            <strong style="font-size:13px;">Update Status &amp; Ownership</strong>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
              <select name="stage" style="padding:8px;border:1px solid #cfd9d3;border-radius:8px;font:inherit;background:#fff;">
                ${STAGES.map((s) => `<option value="${s}" ${lead.stage === s ? 'selected' : ''}>${s.replace(/_/g, ' ')}</option>`).join('')}
              </select>
              <input name="nextAction" value="${escapeHtml(lead.nextAction ?? '')}" placeholder="Next action" style="padding:8px;border:1px solid #cfd9d3;border-radius:8px;font:inherit;" />
            </div>
            <input name="lostReason" value="${escapeHtml(lead.lostReason ?? '')}" placeholder="Lost reason (required if LOST)" style="padding:8px;border:1px solid #cfd9d3;border-radius:8px;font:inherit;" />
            <label style="display:grid;gap:4px;font-size:12px;font-weight:600;">
              Assigned Owner
              <select id="leadOwnerSelect" name="ownerUserId" ${ownerView.disabled ? 'disabled' : ''} style="padding:8px;border:1px solid #cfd9d3;border-radius:8px;font:inherit;background:${ownerView.disabled ? '#f4f7f5' : '#fff'};">
                ${ownerView.html}
              </select>
              <span id="leadOwnerDirectoryNote" ${!ownerView.note && assigneesState !== 'failed' ? 'hidden' : ''} style="font-size:11px;font-weight:400;color:${assigneesState === 'failed' ? '#b42318' : '#5a6a62'};">${escapeHtml(ownerView.note)}${ownerRetryBtn}</span>
            </label>
            <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
              <button type="submit" class="btn btn-primary btn-sm">Save Update</button>
              ${canConvert ? `<button type="button" id="leadConvertBtn" class="btn btn-sm admin-btn-outline" ${isConverted ? 'disabled' : ''}>${isConverted ? 'Already Converted' : 'Convert to Client'}</button>` : ''}
            </div>
          </form>

          <form id="leadFollowUpForm" style="display:grid;gap:6px;padding-top:8px;border-top:1px solid #e6eee9;">
            <strong style="font-size:13px;">Schedule Follow-Up</strong>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
              <input name="dueAt" type="datetime-local" required style="padding:8px;border:1px solid #cfd9d3;border-radius:8px;font:inherit;" />
              <select id="leadFollowUpOwnerSelect" name="followUpOwnerId" ${fuOwnerView.disabled ? 'disabled' : ''} style="padding:8px;border:1px solid #cfd9d3;border-radius:8px;font:inherit;background:${fuOwnerView.disabled ? '#f4f7f5' : '#fff'};">
                ${fuOwnerView.html}
              </select>
            </div>
            <input name="note" required maxlength="500" placeholder="Follow-up note (1–500 chars)" style="padding:8px;border:1px solid #cfd9d3;border-radius:8px;font:inherit;" />
            <button type="submit" class="btn btn-sm admin-btn-outline" style="justify-self:start;">Add Follow-Up</button>
          </form>

          <form id="leadNoteForm" style="display:grid;gap:6px;padding-top:8px;border-top:1px solid #e6eee9;">
            <strong style="font-size:13px;">Add Internal Note</strong>
            <textarea name="body" rows="2" required placeholder="Call summary or internal note…" style="padding:8px;border:1px solid #cfd9d3;border-radius:8px;font:inherit;"></textarea>
            <button type="submit" class="btn btn-sm admin-btn-outline" style="justify-self:start;">Add Note</button>
          </form>

          <form id="leadMeetingForm" style="display:grid;gap:6px;padding-top:8px;border-top:1px solid #e6eee9;">
            <strong style="font-size:13px;">Schedule / Reschedule Meeting</strong>
            <div style="display:grid;grid-template-columns:1fr 140px;gap:8px;">
              <input name="meetingAt" type="datetime-local" required style="padding:8px;border:1px solid #cfd9d3;border-radius:8px;font:inherit;" />
              <input name="timezone" value="${escapeHtml(lead.meetingTimezone ?? 'Asia/Kolkata')}" required style="padding:8px;border:1px solid #cfd9d3;border-radius:8px;font:inherit;" />
            </div>
            <button type="submit" class="btn btn-sm admin-btn-outline" style="justify-self:start;">Schedule Meeting</button>
          </form>
        ` : ''}

        <div style="padding-top:8px;border-top:1px solid #e6eee9;display:grid;gap:6px;">
          <strong style="font-size:13px;">Follow-Ups (${followUps.length})</strong>
          ${followUps.length === 0
            ? `<div style="font-size:12px;color:#5a6a62;">No follow-ups scheduled.</div>`
            : followUps
                .map((f) => {
                  const due = new Date(f.dueAt);
                  const isOverdue = !f.completedAt && due.getTime() < Date.now();
                  const badge = f.completedAt ? 'COMPLETED' : isOverdue ? 'OVERDUE' : 'PENDING';
                  const color = f.completedAt ? '#067647' : isOverdue ? '#b42318' : '#93370d';
                  return `<div style="font-size:12px;padding:6px 8px;border-radius:6px;background:#f7faf8;display:flex;justify-content:space-between;gap:8px;">
                    <span>${escapeHtml(f.note)} · <em>${escapeHtml(due.toLocaleString())}</em> · ${escapeHtml(ownerLabel(f.ownerUserId))}</span>
                    <strong style="color:${color};font-size:11px;">${badge}</strong>
                  </div>`;
                })
                .join('')}
          <strong style="font-size:13px;margin-top:4px;">Notes (${notes.length}) · Events (${events.length})</strong>
          ${notes.map((n) => `<div style="font-size:12px;padding:6px 8px;border-radius:6px;background:#f7faf8;">${escapeHtml(n.body)}</div>`).join('')}
          ${events.slice(0, 6).map((ev) => `<div style="font-size:11px;color:#5a6a62;">${escapeHtml(ev.eventType)}${ev.toStage ? ` → ${escapeHtml(ev.toStage)}` : ''} · ${escapeHtml(new Date(ev.createdAt).toLocaleString())}</div>`).join('')}
        </div>
      </div>
    `;

    // R3-04 (3B): Track explicit user intent ONLY on a real change event.
    panel.querySelector<HTMLSelectElement>('#leadOwnerSelect')?.addEventListener('change', (e) => {
      if (assigneesState !== 'ready') return;
      const raw = (e.currentTarget as HTMLSelectElement).value.trim();
      const next = raw === '' ? null : raw;
      pendingSelectedOwnerId = next;
      ownerChanged = next !== lead.ownerUserId;
    });

    panel.querySelector<HTMLButtonElement>('#retryAssigneesBtn')?.addEventListener('click', () => {
      void loadAssignees();
    });

    panel.querySelector<HTMLFormElement>('#leadUpdateForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.currentTarget as HTMLFormElement;
      const fd = new FormData(form);
      const stage = String(fd.get('stage')) as LeadStage;
      const lostReason = String(fd.get('lostReason') ?? '').trim();
      const nextAction = String(fd.get('nextAction') ?? '').trim();
      if (stage === 'LOST' && !lostReason) {
        showToast('Lost reason is required when marking a lead as Lost.');
        return;
      }
      const patchBody = buildLeadPatchPayload({
        expectedVersion: lead.version,
        stage,
        nextAction,
        lostReason,
        originalOwnerId: lead.ownerUserId,
        selectedOwnerId: ownerChanged ? pendingSelectedOwnerId : lead.ownerUserId,
        ownerChanged,
        directoryState: assigneesState,
      });
      try {
        await apiRequest(`/admin/leads/${encodeURIComponent(lead.id)}`, {
          method: 'PATCH',
          body: patchBody,
        });
        ownerChanged = false;
        pendingSelectedOwnerId = null;
        showToast('Lead updated.');
        await Promise.all([loadDetail(lead.id), loadLeads(true), loadMetrics()]);
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) {
          // R3-04 (3C): Preserve unrelated form edits while refreshing server version & owner.
          const savedStage = stage;
          const savedNextAction = nextAction;
          const savedLostReason = lostReason;
          showToast('Conflict: another teammate updated this lead. Refreshed latest version — review and retry.');
          await loadDetail(lead.id);
          const refreshedForm = mountEl.querySelector<HTMLFormElement>('#leadUpdateForm');
          if (refreshedForm) {
            const stEl = refreshedForm.querySelector<HTMLSelectElement>('select[name="stage"]');
            const naEl = refreshedForm.querySelector<HTMLInputElement>('input[name="nextAction"]');
            const lrEl = refreshedForm.querySelector<HTMLInputElement>('input[name="lostReason"]');
            if (stEl) stEl.value = savedStage;
            if (naEl) naEl.value = savedNextAction;
            if (lrEl) lrEl.value = savedLostReason;
          }
          return;
        }
        showToast(err instanceof ApiError ? err.message : 'Unable to update lead.');
      }
    });

    panel.querySelector<HTMLButtonElement>('#leadConvertBtn')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget as HTMLButtonElement;
      btn.disabled = true;
      try {
        const res = await apiRequest<{ alreadyConverted: boolean }>(`/admin/leads/${encodeURIComponent(lead.id)}/convert`, {
          method: 'POST',
        });
        showToast(res.alreadyConverted ? 'Already converted — linked to existing client.' : 'Converted to client org & brief.');
        await Promise.all([loadDetail(lead.id), loadLeads(true), loadMetrics()]);
      } catch (err) {
        btn.disabled = false;
        showToast(err instanceof ApiError ? err.message : 'Unable to convert lead.');
      }
    });

    panel.querySelector<HTMLFormElement>('#leadFollowUpForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.currentTarget as HTMLFormElement;
      const submitBtn = form.querySelector<HTMLButtonElement>('button[type="submit"]');
      const fd = new FormData(form);
      const rawDue = String(fd.get('dueAt') ?? '').trim();
      const note = String(fd.get('note') ?? '').trim();
      const ownerId = String(fd.get('followUpOwnerId') ?? '').trim();
      if (!rawDue || !note) return;
      if (submitBtn) submitBtn.disabled = true;
      try {
        await apiRequest(`/admin/leads/${encodeURIComponent(lead.id)}/follow-ups`, {
          method: 'POST',
          body: {
            dueAt: new Date(rawDue).toISOString(),
            note,
            ...(ownerId ? { ownerUserId: ownerId } : {}),
          },
        });
        form.reset();
        showToast('Follow-up scheduled.');
        await Promise.all([loadDetail(lead.id), loadLeads(true)]);
      } catch (err) {
        // Retain form contents on error (NEW-04).
        showToast(err instanceof ApiError ? err.message : 'Unable to create follow-up.');
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });

    panel.querySelector<HTMLFormElement>('#leadNoteForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.currentTarget as HTMLFormElement;
      const body = String(new FormData(form).get('body') ?? '').trim();
      if (!body) return;
      try {
        await apiRequest(`/admin/leads/${encodeURIComponent(lead.id)}/notes`, { method: 'POST', body: { body } });
        form.reset();
        showToast('Note added.');
        await loadDetail(lead.id);
      } catch (err) {
        showToast(err instanceof ApiError ? err.message : 'Unable to add note.');
      }
    });

    panel.querySelector<HTMLFormElement>('#leadMeetingForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.currentTarget as HTMLFormElement;
      const fd = new FormData(form);
      const rawDt = String(fd.get('meetingAt') ?? '');
      const timezone = String(fd.get('timezone') ?? 'Asia/Kolkata').trim();
      if (!rawDt) return;
      try {
        await apiRequest(`/admin/leads/${encodeURIComponent(lead.id)}/meeting`, {
          method: 'POST',
          body: { meetingAt: new Date(rawDt).toISOString(), timezone },
        });
        showToast('Meeting scheduled (old pending reminders cancelled).');
        await Promise.all([loadDetail(lead.id), loadLeads(true)]);
      } catch (err) {
        showToast(err instanceof ApiError ? err.message : 'Unable to schedule meeting.');
      }
    });
  }

  async function loadMetrics(): Promise<void> {
    try {
      metrics = await apiRequest<LeadMetrics>('/admin/leads/metrics');
      renderMetrics();
    } catch {
      metrics = null;
      renderMetrics();
    }
  }

  async function loadJobs(): Promise<void> {
    try {
      const res = await apiRequest<{ jobs: JobSummary[] }>('/admin/jobs');
      jobs = res.jobs;
      renderJobs();
    } catch {
      jobs = [];
      renderJobs();
    }
  }

  async function loadDetail(id: string): Promise<void> {
    detailController?.abort();
    detailController = new AbortController();
    const seq = ++detailRequestSeq;
    // Switching leads always resets explicit owner-change intent (3B).
    ownerChanged = false;
    pendingSelectedOwnerId = null;
    try {
      const detail = await apiRequest<LeadDetail>(`/admin/leads/${encodeURIComponent(id)}`, {
        signal: detailController.signal,
      });
      // Ignore late response for a different lead (3D).
      if (seq !== detailRequestSeq || id !== selectedLeadId) return;
      selectedDetail = detail;
      renderDetail();
    } catch (err) {
      if (detailController.signal.aborted || seq !== detailRequestSeq) return;
      showToast(err instanceof ApiError ? err.message : 'Unable to load lead detail.');
    }
  }

  async function loadLeads(reset: boolean): Promise<void> {
    listController?.abort();
    listController = new AbortController();
    const params = new URLSearchParams({ limit: '25' });
    if (search) params.set('search', search);
    if (stageFilter) params.set('stage', stageFilter);
    if (overdueOnly) params.set('overdue', 'true');
    if (!reset && nextCursor) params.set('cursor', nextCursor);

    setBanner('info', 'Loading enquiries…');
    try {
      const res = await apiRequest<{ leads: LeadRow[]; nextCursor: string | null }>(
        `/admin/leads?${params.toString()}`,
        { signal: listController.signal }
      );
      leads = reset ? res.leads : [...leads, ...res.leads];
      nextCursor = res.nextCursor;
      setBanner(null, '');
      renderList();
    } catch (err) {
      if (listController.signal.aborted) return;
      if (err instanceof ApiError && err.status === 403) {
        setBanner('error', 'You do not have permission to view enquiries.');
        return;
      }
      setBanner('error', err instanceof ApiError ? err.message : 'Unable to load enquiries.', true);
    }
  }

  async function loadAssignees(): Promise<void> {
    const seq = ++assigneesRequestSeq;
    assigneesState = 'loading';
    syncOwnerControlsInPlace();
    try {
      const res = await apiRequest<{ assignees: AssigneeOption[] }>('/admin/leads/assignees');
      if (seq !== assigneesRequestSeq) return;
      assignees = res.assignees;
      assigneesState = res.assignees.length === 0 ? 'empty' : 'ready';
    } catch {
      if (seq !== assigneesRequestSeq) return;
      // Preserve last known state as failed WITHOUT clearing existing lead owner!
      assigneesState = 'failed';
    }
    syncOwnerControlsInPlace();
  }

  return {
    open(writeAllowed: boolean, convertAllowed: boolean, userId: string, managerFlag = false): void {
      canWrite = writeAllowed;
      canConvert = convertAllowed;
      isManager = managerFlag;
      currentUserId = userId;
      renderShell();
      void Promise.all([loadAssignees(), loadMetrics(), loadLeads(true)]);
    },
  };
}
