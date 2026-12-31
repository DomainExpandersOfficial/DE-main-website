import {
  fetchAdminDraftSite,
  getDefaultCmsState,
  resetCmsState,
  saveCmsState,
  type CmsState,
} from './data/cmsStore';
import {
  clearAllTeamPhotos,
  deleteTeamPhoto,
  exportAllPhotos,
  getTeamPhoto,
  loadTeamPhotoWithFallback,
  projectPhotoKey,
  stableTeamPhotoKey,
  teamPhotoKey,
} from './data/imageStore';
import { createLeadsInbox, type LeadsInboxHandle } from './features/leads';
import type { ServiceItem } from './types';
import { ApiError, apiRequest, setUnauthorizedHandler } from './utils/api';
import { blobToBase64, sha256BlobHex, uploadPublicImage } from './utils/media';
import { escapeHtml, showToast } from './utils/ui';

type TabKey =
  | 'services'
  | 'projects'
  | 'pipeline'
  | 'team'
  | 'testimonials'
  | 'faqs'
  | 'advisorKb';

const TAB_META: Record<TabKey, { title: string; eyebrow: string; addLabel: string }> = {
  services: { title: 'Services & Capabilities', eyebrow: 'COLLECTION // 01', addLabel: '+ Add Service' },
  projects: { title: 'Projects Portfolio', eyebrow: 'COLLECTION // 02', addLabel: '+ Add Project' },
  pipeline: { title: 'Process Pipeline', eyebrow: 'COLLECTION // 03', addLabel: '+ Add Stage' },
  team: { title: 'Team Directory', eyebrow: 'COLLECTION // 04', addLabel: '+ Add Member' },
  testimonials: { title: 'Client Reviews', eyebrow: 'COLLECTION // 05', addLabel: '+ Add Review' },
  faqs: { title: 'Frequently Asked Questions', eyebrow: 'COLLECTION // 06', addLabel: '+ Add FAQ' },
  advisorKb: { title: 'Project Advisor Knowledge Base', eyebrow: 'COLLECTION // 07', addLabel: '+ Add Answer' },
};

// Initial state is locked until GET /api/v1/admin/site returns the working server revision (A1.2, A1.3).
let state: CmsState = getDefaultCmsState();
let activeTab: TabKey = 'services';
let dirty = false;
const dirtyTabs = new Set<TabKey>();
let draftLoading = false;
let draftLoadFailed = false;
let draftLoadedForUserId: string | null = null;
let activeRevisionId: string | null = null;

function markTabDirty(tab: TabKey = activeTab): void {
  dirtyTabs.add(tab);
  dirty = dirtyTabs.size > 0;
  setStatus(`Unsaved (${dirtyTabs.size} tab${dirtyTabs.size === 1 ? '' : 's'})`, true);
  syncActionButtons();
}

function clearTabDirty(tab: TabKey): void {
  dirtyTabs.delete(tab);
  dirty = dirtyTabs.size > 0;
  syncActionButtons();
}

function setBanner(
  kind: 'info' | 'error' | 'conflict' | null,
  html: string
): void {
  const banner = document.getElementById('adminSyncBanner');
  if (!banner) return;
  if (!kind) {
    banner.hidden = true;
    banner.innerHTML = '';
    return;
  }
  banner.hidden = false;
  if (kind === 'error') {
    banner.style.background = '#fef3f2';
    banner.style.borderColor = '#fecdca';
    banner.style.color = '#b42318';
  } else if (kind === 'conflict') {
    banner.style.background = '#fffaeb';
    banner.style.borderColor = '#fedf89';
    banner.style.color = '#93370d';
  } else {
    banner.style.background = '#f4faf6';
    banner.style.borderColor = '#cde4d6';
    banner.style.color = '#1c2a23';
  }
  banner.innerHTML = html;
}

function syncActionButtons(): void {
  const saveBtn = document.getElementById('saveAllBtn') as HTMLButtonElement | null;
  const addBtn = document.getElementById('addItemBtn') as HTMLButtonElement | null;
  const publishBtn = document.getElementById('publishDraftBtn') as HTMLButtonElement | null;
  const locked = draftLoading || draftLoadFailed;

  if (saveBtn) saveBtn.disabled = locked;
  if (addBtn) addBtn.disabled = locked;
  if (publishBtn) {
    const canPublish = Boolean(currentStaff?.permissions.includes('cms:publish'));
    publishBtn.hidden = !canPublish;
    // Block publishing while any collection has unsaved edits (A1.8).
    publishBtn.disabled = locked || dirtyTabs.size > 0 || !currentDraftRevisionId;
    publishBtn.title = dirtyTabs.size > 0 ? 'Save all edited tabs before publishing.' : '';
  }
}

function setStatus(text: string, isDirty = false): void {
  dirty = isDirty || dirtyTabs.size > 0;
  const el = document.getElementById('saveStatus');
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('is-dirty', dirty);
}

function updateCounts(): void {
  (Object.keys(TAB_META) as TabKey[]).forEach((key) => {
    const el = document.getElementById(`count-${key}`);
    if (el) el.textContent = String(state[key].length);
  });
}

function fieldInput(label: string, name: string, value: string, type = 'text'): string {
  return `
    <label class="admin-field">
      <span>${escapeHtml(label)}</span>
      <input type="${escapeHtml(type)}" data-field="${escapeHtml(name)}" value="${escapeHtml(value)}" />
    </label>`;
}

function fieldArea(label: string, name: string, value: string, rows = 3): string {
  return `
    <label class="admin-field admin-field-full">
      <span>${escapeHtml(label)}</span>
      <textarea rows="${rows}" data-field="${escapeHtml(name)}">${escapeHtml(value)}</textarea>
    </label>`;
}

const photoPreviewUrls = new Map<number, string>();
const projectPreviewUrls = new Map<number, string>();

const teamUploadSeq = new Map<string, number>();
const projectUploadSeq = new Map<string, number>();

async function hydrateAdminTeamPhotos(): Promise<void> {
  for (const url of photoPreviewUrls.values()) {
    URL.revokeObjectURL(url);
  }
  photoPreviewUrls.clear();

  for (let i = 0; i < state.team.length; i += 1) {
    const m = state.team[i];
    if (m.photoUrl) continue;
    const blob = await loadTeamPhotoWithFallback(m, i).catch(() => undefined);
    if (blob) {
      photoPreviewUrls.set(i, URL.createObjectURL(blob));
    }
  }
}

async function hydrateAdminProjectPhotos(): Promise<void> {
  for (const url of projectPreviewUrls.values()) {
    URL.revokeObjectURL(url);
  }
  projectPreviewUrls.clear();

  for (let i = 0; i < state.projects.length; i += 1) {
    const p = state.projects[i];
    if (p.imageUrl) continue;
    const blob = await getTeamPhoto(projectPhotoKey(p.id, i)).catch(() => undefined);
    if (blob) {
      projectPreviewUrls.set(i, URL.createObjectURL(blob));
    }
  }
}

function renderCardHeader(index: number, title: string, subtitle: string): string {
  return `
    <div class="admin-card-head">
      <div>
        <span class="mono-index">#0${index + 1}</span>
        <strong>${escapeHtml(title || 'Untitled item')}</strong>
        <small>${escapeHtml(subtitle)}</small>
      </div>
      <button type="button" class="btn-link-danger" data-delete-idx="${index}">Delete</button>
    </div>`;
}

function renderEditor(): void {
  const editor = document.getElementById('adminEditor');
  const titleEl = document.getElementById('workspaceTitle');
  const eyEl = document.getElementById('workspaceEyebrow');
  const addBtn = document.getElementById('addItemBtn');
  if (!editor || !titleEl || !eyEl || !addBtn) return;

  const meta = TAB_META[activeTab];
  titleEl.textContent = meta.title;
  eyEl.textContent = meta.eyebrow;
  addBtn.textContent = meta.addLabel;

  let html = '';

  if (activeTab === 'services') {
    html = state.services
      .map(
        (s, i) => `
      <article class="admin-item-card" data-idx="${i}">
        ${renderCardHeader(i, s.title, s.badge)}
        <div class="admin-grid">
          ${fieldInput('Number', 'number', s.number)}
          ${fieldInput('Badge', 'badge', s.badge)}
          ${fieldInput('Title', 'title', s.title)}
          ${fieldInput('Tagline', 'tagline', s.tagline)}
          ${fieldInput('Benchmark Metric', 'metrics', s.metrics)}
          ${fieldInput('Telemetry Chip', 'telemetry', s.telemetry)}
          ${fieldArea('Description', 'description', s.description, 2)}
          ${fieldArea('Capabilities (one per line)', 'capabilities', s.capabilities.join('\n'), 4)}
        </div>
      </article>`
      )
      .join('');
  } else if (activeTab === 'projects') {
    html = state.projects
      .map((p, i) => {
        const previewUrl = projectPreviewUrls.get(i) ?? p.imageUrl;
        return `
      <article class="admin-item-card" data-idx="${i}">
        ${renderCardHeader(i, p.title, p.url)}
        <div class="admin-photo-row">
          <div class="admin-project-thumb">
            ${previewUrl
              ? `<img src="${escapeHtml(previewUrl)}" alt="${escapeHtml(p.title)} preview" />`
              : `<span>${escapeHtml(p.number)}</span>`}
          </div>
          <div class="admin-photo-controls">
            <span class="mono-label">Project Preview Image (Full Original Quality)</span>
            <div class="admin-photo-btns">
              <label class="btn btn-sm admin-btn-outline" for="project-photo-${i}">
                ${previewUrl ? 'Change Image' : 'Upload Image'}
              </label>
              <input type="file" id="project-photo-${i}" accept="image/*" data-project-photo-idx="${i}" hidden />
              ${previewUrl
                ? `<button type="button" class="btn-link-danger" data-remove-project-photo="${i}">Remove Image</button>`
                : ''}
            </div>
          </div>
        </div>
        <div class="admin-grid">
          ${fieldInput('Number', 'number', p.number)}
          ${fieldInput('Title', 'title', p.title)}
          ${fieldInput('URL', 'url', p.url, 'url')}
          ${fieldInput('Client', 'client', p.client)}
          ${fieldInput('Category', 'category', p.category)}
          ${fieldInput('Link Text', 'linkText', p.linkText)}
          ${fieldInput('Stat Short (e.g. 15 Lakh+)', 'statShort', p.statShort)}
          ${fieldInput('Stat Label', 'statLabel', p.statLabel)}
          ${fieldInput('Metrics Summary', 'metrics', p.metrics)}
          <label class="admin-field admin-checkbox">
            <input type="checkbox" data-field="external" ${p.external ? 'checked' : ''} />
            <span>Open URL directly in new tab</span>
          </label>
          ${fieldArea('Description', 'description', p.description, 3)}
          ${fieldArea('Tags (comma separated)', 'tags', p.tags.join(', '), 2)}
          ${fieldArea('Features (one per line)', 'features', p.features.join('\n'), 4)}
        </div>
      </article>`;
      })
      .join('');
  } else if (activeTab === 'pipeline') {
    html = state.pipeline
      .map(
        (st, i) => `
      <article class="admin-item-card" data-idx="${i}">
        ${renderCardHeader(i, st.phase, st.code)}
        <div class="admin-grid">
          ${fieldInput('Number', 'number', st.number)}
          ${fieldInput('Code', 'code', st.code)}
          ${fieldInput('Phase', 'phase', st.phase)}
          ${fieldInput('System Tag', 'systemTag', st.systemTag)}
          ${fieldInput('Headline Title', 'title', st.title)}
          ${fieldInput('Coordinates', 'coord', st.coord)}
          ${fieldInput('CMS Step Title', 'cmsTitle', st.cmsTitle)}
          ${fieldInput('CMS Step Summary', 'cmsDesc', st.cmsDesc)}
          ${fieldArea('Description', 'description', st.description, 2)}
          ${fieldArea('Capabilities (comma separated)', 'capabilities', st.capabilities.join(', '), 2)}
        </div>
      </article>`
      )
      .join('');
  } else if (activeTab === 'team') {
    html = state.team
      .map((m, i) => {
        const previewUrl = photoPreviewUrls.get(i) ?? m.photoUrl;
        return `
      <article class="admin-item-card" data-idx="${i}">
        ${renderCardHeader(i, m.name, m.role)}
        <div class="admin-photo-row">
          <div class="team-avatar ${previewUrl ? 'has-photo' : ''}">
            ${
              previewUrl
                ? `<img src="${escapeHtml(previewUrl)}" alt="${escapeHtml(m.name)}" class="team-avatar-img" />`
                : escapeHtml(m.initials || 'TM')
            }
          </div>
          <div class="admin-photo-controls">
            <span class="mono-label">Profile Photo (Full Original Quality)</span>
            <div class="admin-photo-btns">
              <label class="btn btn-sm admin-btn-outline" for="team-photo-${i}">
                ${previewUrl ? 'Change Photo' : 'Upload Photo'}
              </label>
              <input type="file" id="team-photo-${i}" accept="image/*" data-photo-idx="${i}" hidden />
              ${
                previewUrl
                  ? `<button type="button" class="btn-link-danger" data-remove-photo="${i}">Remove Photo</button>`
                  : ''
              }
            </div>
            <small>Stored untouched at full original resolution in IndexedDB (no compression).</small>
          </div>
        </div>
        <div class="admin-grid">
          ${fieldInput('Full Name', 'name', m.name)}
          ${fieldInput('Initials', 'initials', m.initials)}
          ${fieldInput('Role / Title', 'role', m.role)}
          ${fieldInput('Email', 'email', m.email, 'email')}
        </div>
      </article>`;
      })
      .join('');
  } else if (activeTab === 'testimonials') {
    html = state.testimonials
      .map(
        (t, i) => `
      <article class="admin-item-card" data-idx="${i}">
        ${renderCardHeader(i, t.author, t.company)}
        <div class="admin-grid">
          ${fieldInput('Author Name', 'author', t.author)}
          ${fieldInput('Initials', 'initials', t.initials)}
          ${fieldInput('Company', 'company', t.company)}
          ${fieldInput('Rating (1–5)', 'rating', String(t.rating), 'number')}
          ${fieldArea('Quote / Review Note', 'note', t.note, 3)}
        </div>
      </article>`
      )
      .join('');
  } else if (activeTab === 'faqs') {
    html = state.faqs
      .map(
        (f, i) => `
      <article class="admin-item-card" data-idx="${i}">
        ${renderCardHeader(i, f.question, f.category)}
        <div class="admin-grid">
          ${fieldInput('Category Tag', 'category', f.category)}
          ${fieldInput('Highlight Badge', 'highlight', f.highlight)}
          ${fieldArea('Question', 'question', f.question, 2)}
          ${fieldArea('Answer', 'answer', f.answer, 3)}
        </div>
      </article>`
      )
      .join('');
  } else if (activeTab === 'advisorKb') {
    html = state.advisorKb
      .map(
        (a, i) => `
      <article class="admin-item-card" data-idx="${i}">
        ${renderCardHeader(i, a.tag, a.keys.join(', '))}
        <div class="admin-grid">
          ${fieldInput('Tag', 'tag', a.tag)}
          ${fieldInput('Keywords (comma separated)', 'keys', a.keys.join(', '))}
          ${fieldInput('CTA Label', 'ctaText', a.ctaText)}
          ${fieldInput('CTA Link', 'ctaHref', a.ctaHref)}
          ${fieldArea('Answer Text', 'answer', a.answer, 3)}
        </div>
      </article>`
      )
      .join('');
  }

  editor.innerHTML = html || `<div class="admin-empty">No items in this collection yet. Click <strong>${escapeHtml(meta.addLabel)}</strong> to create one.</div>`;

  editor.querySelectorAll<HTMLButtonElement>('[data-delete-idx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.deleteIdx);
      state[activeTab].splice(idx, 1);
      renderEditor();
      updateCounts();
      markTabDirty(activeTab);
    });
  });

  // Per-member image upload -> POST /admin/media -> presigned PUT -> /finalize (BUG-04, A2.2–A2.4)
  editor.querySelectorAll<HTMLInputElement>('[data-photo-idx]').forEach((fileInput) => {
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      const idx = Number(fileInput.dataset.photoIdx);
      const member = state.team[idx];
      if (!file || !member) return;
      if (!member.id) {
        member.id = `member-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      }
      const memberId = member.id;
      const nextSeq = (teamUploadSeq.get(memberId) ?? 0) + 1;
      teamUploadSeq.set(memberId, nextSeq);

      try {
        showToast(`Uploading photo for ${member.name}…`);
        const uploaded = await uploadPublicImage(file, 'team', memberId);
        // Ignore stale upload completion if a newer selection started (A2.3).
        if (teamUploadSeq.get(memberId) !== nextSeq) return;
        const current = state.team.find((m) => m.id === memberId);
        if (!current) return;
        current.mediaId = uploaded.mediaId;
        current.photoUrl = uploaded.url;
        markTabDirty('team');
        await hydrateAdminTeamPhotos();
        renderEditor();
        showToast(`Photo uploaded & verified for ${current.name}. Save tab to persist in draft.`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Photo upload failed. Previous image kept.');
      } finally {
        fileInput.value = '';
      }
    });
  });

  editor.querySelectorAll<HTMLButtonElement>('[data-remove-photo]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const idx = Number(btn.dataset.removePhoto);
      const member = state.team[idx];
      if (!member) return;
      await deleteTeamPhoto(stableTeamPhotoKey(member, idx)).catch(() => undefined);
      await deleteTeamPhoto(teamPhotoKey(member.email, idx)).catch(() => undefined);
      delete member.photoUrl;
      delete member.mediaId;
      await hydrateAdminTeamPhotos();
      renderEditor();
      markTabDirty('team');
      showToast(`Photo reference removed for ${member.name}.`);
    });
  });

  // Per-project image upload -> POST /admin/media -> presigned PUT -> /finalize (BUG-04, A2.2–A2.4)
  editor.querySelectorAll<HTMLInputElement>('[data-project-photo-idx]').forEach((fileInput) => {
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      const idx = Number(fileInput.dataset.projectPhotoIdx);
      const project = state.projects[idx];
      if (!file || !project) return;
      const projectId = project.id;
      const nextSeq = (projectUploadSeq.get(projectId) ?? 0) + 1;
      projectUploadSeq.set(projectId, nextSeq);

      try {
        showToast(`Uploading image for ${project.title}…`);
        const uploaded = await uploadPublicImage(file, 'projects', projectId);
        if (projectUploadSeq.get(projectId) !== nextSeq) return;
        const current = state.projects.find((p) => p.id === projectId);
        if (!current) return;
        current.mediaId = uploaded.mediaId;
        current.imageUrl = uploaded.url;
        markTabDirty('projects');
        await hydrateAdminProjectPhotos();
        renderEditor();
        showToast(`Image uploaded & verified for ${current.title}. Save tab to persist in draft.`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Image upload failed. Previous image kept.');
      } finally {
        fileInput.value = '';
      }
    });
  });

  editor.querySelectorAll<HTMLButtonElement>('[data-remove-project-photo]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const idx = Number(btn.dataset.removeProjectPhoto);
      const project = state.projects[idx];
      if (!project) return;
      await deleteTeamPhoto(projectPhotoKey(project.id, idx)).catch(() => undefined);
      delete project.imageUrl;
      delete project.mediaId;
      await hydrateAdminProjectPhotos();
      renderEditor();
      markTabDirty('projects');
      showToast(`Image reference removed for ${project.title}.`);
    });
  });

  editor.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('[data-field]').forEach((input) => {
    input.addEventListener('input', () => {
      const card = input.closest<HTMLElement>('[data-idx]');
      if (!card) return;
      const idx = Number(card.dataset.idx);
      const field = input.dataset.field ?? '';
      const rawVal = input instanceof HTMLInputElement && input.type === 'checkbox' ? input.checked : input.value;
      const target = state[activeTab][idx] as unknown as Record<string, unknown>;

      const parseList = (value: unknown, sep: '\n' | ','): string[] =>
        String(value)
          .split(sep)
          .map((x) => x.trim())
          .filter(Boolean);

      if (field === 'features' || (field === 'capabilities' && activeTab === 'services')) {
        target[field] = parseList(rawVal, '\n');
      } else if (field === 'tags' || field === 'keys' || (field === 'capabilities' && activeTab === 'pipeline')) {
        target[field] = parseList(rawVal, ',');
      } else if (field === 'rating') {
        target[field] = Math.max(1, Math.min(5, Number(rawVal) || 5));
      } else {
        target[field] = rawVal;
      }

      markTabDirty(activeTab);
    });
  });
}

function addNewItem(): void {
  const n = String(state[activeTab].length + 1).padStart(2, '0');
  if (activeTab === 'services') {
    const item: ServiceItem = {
      id: `service-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      number: n,
      title: 'NEW SERVICE',
      badge: 'CUSTOM',
      tagline: 'Service tagline',
      description: 'Describe what this discipline delivers.',
      metrics: 'Benchmark metric',
      telemetry: 'ACTIVE',
      capabilities: ['Capability 1'],
    };
    state.services.push(item);
  } else if (activeTab === 'projects') {
    state.projects.push({
      id: `project-${Date.now()}`,
      number: n,
      title: 'New Project',
      url: 'https://domainexpanders.in',
      external: true,
      client: 'Client Name',
      category: 'Category',
      statShort: 'LIVE',
      statLabel: 'Production',
      metrics: 'Live Production System',
      description: 'Project overview.',
      tags: ['Web'],
      linkText: 'View Project',
      features: ['Feature 1'],
    });
  } else if (activeTab === 'pipeline') {
    state.pipeline.push({
      id: `stage-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      number: n,
      code: `PHASE_${n}_NEW`,
      phase: 'STAGE',
      title: 'New Stage Title.',
      cmsTitle: 'STAGE SUBTITLE',
      cmsDesc: 'Short summary.',
      description: 'Stage description.',
      capabilities: ['STEP 1'],
      systemTag: 'STAGE_TAG',
      coord: 'SYS.OPS',
    });
  } else if (activeTab === 'team') {
    state.team.push({
      id: `member-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: 'New Member',
      initials: 'NM',
      role: 'Role',
      email: 'name@domainexpanders.in',
    });
  } else if (activeTab === 'testimonials') {
    state.testimonials.push({ id: `rev-${Date.now()}`, author: 'Client Name', initials: 'CN', company: 'Company', rating: 5, note: 'Verified client review quote.' });
  } else if (activeTab === 'faqs') {
    state.faqs.push({ id: `faq-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, question: 'New question?', answer: 'Answer goes here.', category: 'GENERAL', highlight: 'INFO' });
  } else if (activeTab === 'advisorKb') {
    state.advisorKb.push({ id: `kb-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, keys: ['keyword'], tag: 'INFO', answer: 'Advisor response text.', ctaText: 'Learn more →', ctaHref: 'services.html' });
  }
  renderEditor();
  updateCounts();
  markTabDirty(activeTab);
}

interface StaffProfile {
  id: string;
  email: string;
  displayName: string;
  status: 'INVITED' | 'ACTIVE' | 'SUSPENDED';
  mfaEnabled: boolean;
  roles: string[];
  permissions: string[];
}

interface MeResponse {
  user: StaffProfile;
  expiresAt: string;
}

let currentStaff: StaffProfile | null = null;
let currentDraftRevisionId: string | null = null;
let leadsInbox: LeadsInboxHandle | null = null;

function renderStaffBadge(user: StaffProfile | null): void {
  const pill = document.getElementById('staffIdentityPill');
  const salesBtn = document.getElementById('salesInboxTabBtn') as HTMLButtonElement | null;
  if (salesBtn) {
    salesBtn.hidden = !user || !user.permissions.includes('leads:read');
  }
  if (!pill) return;
  if (!user) {
    pill.hidden = true;
    pill.textContent = '';
    syncActionButtons();
    return;
  }
  pill.hidden = false;
  pill.textContent = `${user.displayName} (${user.roles.join(', ')})`;
  syncActionButtons();
}

/**
 * Re-displays the sign-in gate on session expiry WITHOUT clearing in-memory CMS edits (Phase 1G).
 */
function showGatePreservingEdits(message: string): void {
  const gate = document.getElementById('adminGate');
  const app = document.getElementById('adminApp');
  const desc = document.getElementById('gateDesc');
  const err = document.getElementById('gateError');
  const input = document.getElementById('gateInput') as HTMLInputElement | null;
  if (!gate || !app) return;

  currentStaff = null;
  renderStaffBadge(null);
  app.hidden = true;
  gate.hidden = false;

  if (desc) {
    desc.textContent = dirty
      ? `${message} Your unsaved edits are preserved in memory — sign in again to continue.`
      : message;
  }
  if (err) {
    err.hidden = true;
    err.textContent = '';
  }
  input?.focus();
}

function initGate(onUnlock: (user: StaffProfile) => void): void {
  const gate = document.getElementById('adminGate');
  const app = document.getElementById('adminApp');
  const form = document.getElementById('adminGateForm');
  const input = document.getElementById('gateInput') as HTMLInputElement | null;
  const submit = document.getElementById('gateSubmit') as HTMLButtonElement | null;
  const err = document.getElementById('gateError');
  if (!gate || !app || !form || !input || !submit || !err) return;

  const showApp = (user: StaffProfile) => {
    currentStaff = user;
    renderStaffBadge(user);
    gate.hidden = true;
    app.hidden = false;
    onUnlock(user);
  };

  setUnauthorizedHandler(() => {
    if (!currentStaff) return;
    showGatePreservingEdits('Your session expired or was revoked.');
  });

  // Show / Hide sign-in token toggle (accessible)
  const toggleBtn = document.getElementById('togglePassBtn');
  toggleBtn?.addEventListener('click', () => {
    const isHidden = input.type === 'password';
    input.type = isHidden ? 'text' : 'password';
    toggleBtn.textContent = isHidden ? 'Hide' : 'Show';
    toggleBtn.setAttribute('aria-pressed', String(isHidden));
    toggleBtn.setAttribute('aria-label', isHidden ? 'Hide token' : 'Show token');
    input.focus();
  });

  // Attempt to resume an existing valid HTTP-only server session.
  void apiRequest<MeResponse>('/me', { retries: 1 })
    .then((res) => {
      showApp(res.user);
    })
    .catch((e) => {
      if (e instanceof ApiError && e.status === 0) {
        err.textContent = 'Backend API is unreachable. Start the API server or check /api/v1 routing.';
        err.hidden = false;
      }
    });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const idToken = input.value.trim();
    err.hidden = true;
    input.removeAttribute('aria-invalid');

    if (idToken.length < 10) {
      err.textContent = 'Please enter a valid sign-in token.';
      err.hidden = false;
      input.setAttribute('aria-invalid', 'true');
      input.focus();
      return;
    }

    submit.disabled = true;
    const prevLabel = submit.textContent;
    submit.textContent = 'Signing in…';

    try {
      const res = await apiRequest<MeResponse>('/auth/session', {
        method: 'POST',
        body: { idToken },
      });
      input.value = '';
      showApp(res.user);
      if (dirty) {
        showToast('Signed back in — unsaved edits preserved.');
      }
    } catch (error) {
      const msg =
        error instanceof ApiError
          ? error.message
          : 'Unable to sign in right now. Please try again.';
      err.textContent = msg;
      err.hidden = false;
      input.setAttribute('aria-invalid', 'true');
      input.select();
    } finally {
      submit.disabled = false;
      submit.textContent = prevLabel;
    }
  });
}

async function loadServerDraft(user: StaffProfile, forceReload = false): Promise<void> {
  // Discard prior-user unsaved edits on account change (A1.4).
  if (draftLoadedForUserId && draftLoadedForUserId !== user.id) {
    dirtyTabs.clear();
    dirty = false;
    currentDraftRevisionId = null;
    activeRevisionId = null;
    forceReload = true;
  }

  // Keep unsaved in-memory edits on same-user reauth (A1.4).
  if (!forceReload && draftLoadedForUserId === user.id && dirtyTabs.size > 0) {
    setBanner(
      'info',
      `Re-authenticated. Your unsaved edits (${dirtyTabs.size} tab${dirtyTabs.size === 1 ? '' : 's'}) are preserved in memory.`
    );
    syncActionButtons();
    return;
  }

  draftLoading = true;
  draftLoadFailed = false;
  syncActionButtons();
  setBanner('info', 'Loading working draft from server…');

  try {
    const remote = await fetchAdminDraftSite();
    draftLoadedForUserId = user.id;
    activeRevisionId = remote.activeRevisionId;
    currentDraftRevisionId = remote.revisionId;

    if (!remote.content) {
      // Confirmed empty site (no server revision yet) — allow explicit initial seed/save (A1.3).
      state = getDefaultCmsState();
      setBanner(
        'info',
        'No server revision exists yet. Review defaults and click <strong>Save Current Tab</strong> to create the initial draft.'
      );
      setStatus('Empty server site', false);
    } else {
      state = remote.content;
      const revLabel = remote.revisionNumber !== null ? `rev-${remote.revisionNumber}` : 'draft';
      const pubNote = remote.revisionId === remote.activeRevisionId ? 'Published' : 'Draft';
      setBanner(null, '');
      setStatus(`${pubNote} · ${revLabel}`, false);
    }

    dirtyTabs.clear();
    dirty = false;
    updateCounts();
    renderEditor();
  } catch (error) {
    // NEVER replace a failed response with editable defaults (A1.3).
    draftLoadFailed = true;
    const msg = error instanceof ApiError ? error.message : 'Unable to load the server draft.';
    setBanner(
      'error',
      `${escapeHtml(msg)} <button type="button" id="retryDraftLoadBtn" class="btn btn-sm admin-btn-outline" style="margin-left:8px;">Retry</button>`
    );
    setStatus('Load failed', false);
    document.getElementById('retryDraftLoadBtn')?.addEventListener('click', () => {
      void loadServerDraft(user, true);
    });
  } finally {
    draftLoading = false;
    syncActionButtons();
  }
}

function summarizeItemDiff(
  localItems: ({ id: string } & Record<string, unknown>)[],
  serverItems: ({ id: string } & Record<string, unknown>)[]
): string[] {
  const byId = new Map(serverItems.map((it) => [it.id, it]));
  const changed: string[] = [];
  for (const item of localItems) {
    const srv = byId.get(item.id);
    if (!srv) {
      changed.push(`+ ${item.id} (local only)`);
    } else if (JSON.stringify(srv) !== JSON.stringify(item)) {
      changed.push(`~ ${item.id} (differs from server)`);
    }
  }
  for (const srv of serverItems) {
    if (!localItems.some((it) => it.id === srv.id)) {
      changed.push(`- ${srv.id} (added on server)`);
    }
  }
  return changed.slice(0, 8);
}

let initialized = false;

function startCms(user: StaffProfile): void {
  renderStaffBadge(user);
  if (initialized) {
    void loadServerDraft(user, false);
    return;
  }
  initialized = true;
  updateCounts();
  void Promise.all([hydrateAdminTeamPhotos(), hydrateAdminProjectPhotos()]).then(() => {
    if (activeTab === 'team' || activeTab === 'projects') renderEditor();
  });
  void loadServerDraft(user, true);

  document.getElementById('lockBtn')?.addEventListener('click', async () => {
    try {
      await apiRequest('/auth/logout', { method: 'POST' });
    } catch {
      // Clear local UI state even if the session was already revoked server-side.
    }
    showGatePreservingEdits('You have signed out.');
  });

  document.getElementById('logoutAllBtn')?.addEventListener('click', async () => {
    if (!window.confirm('Sign out and revoke sessions on ALL devices?')) return;
    try {
      await apiRequest('/auth/logout-all', { method: 'POST' });
      showGatePreservingEdits('Signed out from all devices.');
    } catch (error) {
      showToast(error instanceof ApiError ? error.message : 'Unable to revoke all sessions.');
    }
  });

  void currentStaff;

  document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-tab], [data-admin-view]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const editorEl = document.getElementById('adminEditor');
      const leadsEl = document.getElementById('leadsWorkspace');
      const actionsEl = document.querySelector<HTMLElement>('.admin-workspace-actions');
      if (editorEl) editorEl.hidden = false;
      if (leadsEl) leadsEl.hidden = true;
      if (actionsEl) actionsEl.hidden = false;
      activeTab = (btn.dataset.tab as TabKey) || 'services';
      renderEditor();
    });
  });

  document.getElementById('salesInboxTabBtn')?.addEventListener('click', (e) => {
    if (!currentStaff) return;
    document.querySelectorAll('[data-tab], [data-admin-view]').forEach((b) => b.classList.remove('active'));
    (e.currentTarget as HTMLButtonElement).classList.add('active');
    const editorEl = document.getElementById('adminEditor');
    const leadsEl = document.getElementById('leadsWorkspace');
    const actionsEl = document.querySelector<HTMLElement>('.admin-workspace-actions');
    const eyebrow = document.getElementById('workspaceEyebrow');
    const title = document.getElementById('workspaceTitle');
    if (editorEl) editorEl.hidden = true;
    if (actionsEl) actionsEl.hidden = true;
    if (eyebrow) eyebrow.textContent = 'SALES // CRM';
    if (title) title.textContent = 'Enquiries & Sales Inbox';
    if (leadsEl) {
      leadsEl.hidden = false;
      if (!leadsInbox) leadsInbox = createLeadsInbox(leadsEl);
      leadsInbox.open(
        currentStaff.permissions.includes('leads:write'),
        currentStaff.permissions.includes('leads:convert'),
        currentStaff.id
      );
    }
  });

  document.getElementById('addItemBtn')?.addEventListener('click', addNewItem);
  // Portable backup archive with actual image bytes + SHA-256 checksums (BUG-05, A2.5–A2.6)
  document.getElementById('exportPhotosBtn')?.addEventListener('click', async () => {
    try {
      const entries = await exportAllPhotos();
      const photos: Record<string, unknown>[] = [];
      const unreadable: string[] = [];

      for (const entry of entries) {
        try {
          const [sha256, dataBase64] = await Promise.all([
            sha256BlobHex(entry.blob),
            blobToBase64(entry.blob),
          ]);
          const isProject = entry.key.startsWith('project:') || entry.key.startsWith('project-idx:');
          photos.push({
            key: entry.key,
            ownerCollection: isProject ? 'projects' : 'team',
            mimeType: entry.mimeType,
            sizeBytes: entry.sizeBytes,
            sha256,
            dataBase64,
          });
        } catch {
          unreadable.push(entry.key);
        }
      }

      const archive = {
        schemaVersion: 2,
        status: unreadable.length === 0 ? 'complete' : 'incomplete',
        exportedAt: new Date().toISOString(),
        origin: window.location.origin,
        counts: {
          services: state.services.length,
          projects: state.projects.length,
          pipeline: state.pipeline.length,
          team: state.team.length,
          testimonials: state.testimonials.length,
          faqs: state.faqs.length,
          advisorKb: state.advisorKb.length,
          photosExported: photos.length,
          photosUnreadable: unreadable.length,
        },
        unreadableKeys: unreadable,
        content: state,
        photos,
      };
      const blob = new Blob([JSON.stringify(archive, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `domain-expanders-backup-archive-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast(
        unreadable.length === 0
          ? `Exported complete archive with ${photos.length} photo file(s) & checksums.`
          : `Exported incomplete archive (${unreadable.length} unreadable file(s) flagged).`
      );
    } catch {
      showToast('Unable to export IndexedDB photo archive.');
    }
  });

  document.getElementById('publishDraftBtn')?.addEventListener('click', async () => {
    if (!currentStaff) return;
    if (dirtyTabs.size > 0) {
      showToast('Save all unsaved tabs before publishing.');
      return;
    }
    if (!currentDraftRevisionId) {
      showToast('Save a draft to the server first before publishing.');
      return;
    }
    const targetRevId = currentDraftRevisionId;
    const publishBtn = document.getElementById('publishDraftBtn') as HTMLButtonElement | null;
    if (publishBtn) publishBtn.disabled = true;
    try {
      await apiRequest(`/admin/revisions/${encodeURIComponent(targetRevId)}/publish`, {
        method: 'POST',
      });
      await loadServerDraft(currentStaff, true);
      if (activeRevisionId === targetRevId) {
        setStatus('Published', false);
        showToast('Revision published live and verified.');
      } else {
        showToast('Publish sent — refreshed active pointer from server.');
      }
    } catch (error) {
      showToast(error instanceof ApiError ? error.message : 'Unable to publish draft.');
      // On timeout/unclear outcome, refresh server pointer before allowing retry (A1.8).
      if (error instanceof ApiError && error.status === 0 && currentStaff) {
        await loadServerDraft(currentStaff, true);
      }
    } finally {
      syncActionButtons();
    }
  });

  document.getElementById('saveAllBtn')?.addEventListener('click', async () => {
    if (!currentStaff || draftLoading || draftLoadFailed) return;
    const tabToSave = activeTab;
    const itemsToSave = structuredClone(state[tabToSave]);
    const saveBtn = document.getElementById('saveAllBtn') as HTMLButtonElement | null;
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = 'Saving…';
    }
    try {
      const res = await apiRequest<{ revisionId: string; revisionNumber: number }>(`/admin/${tabToSave}`, {
        method: 'PUT',
        body: {
          baseRevision: currentDraftRevisionId,
          items: itemsToSave,
          changeSummary: `Saved ${tabToSave} from Admin Studio`,
        },
      });
      currentDraftRevisionId = res.revisionId;
      clearTabDirty(tabToSave);
      setBanner(null, '');
      setStatus(`Draft saved · rev-${res.revisionNumber}`, dirtyTabs.size > 0);
      showToast(`Saved ${TAB_META[tabToSave].title} as draft rev-${res.revisionNumber}.`);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        // Keep local edits intact, fetch latest working draft, and show diff options (A1.7).
        const latest = await fetchAdminDraftSite().catch(() => null);
        const serverItems = (latest?.content?.[tabToSave] ?? []) as unknown as ({ id: string } & Record<string, unknown>)[];
        const diffLines = summarizeItemDiff(
          itemsToSave as unknown as ({ id: string } & Record<string, unknown>)[],
          serverItems
        );
        const diffHtml = diffLines.length
          ? `<ul style="margin:6px 0 8px 18px;padding:0;">${diffLines.map((l) => `<li>${escapeHtml(l)}</li>`).join('')}</ul>`
          : '';
        setBanner(
          'conflict',
          `<strong>Save conflict (409):</strong> Another editor updated the draft before you saved. Your local edits are still intact.${diffHtml}` +
            `<button type="button" id="conflictReloadBtn" class="btn btn-sm admin-btn-outline" style="margin-right:8px;">Reload Server Draft</button>` +
            `<button type="button" id="conflictReapplyBtn" class="btn btn-sm btn-primary">Reapply My Edits on Latest</button>`
        );
        setStatus('Conflict — review changes', true);
        document.getElementById('conflictReloadBtn')?.addEventListener('click', () => {
          if (currentStaff) void loadServerDraft(currentStaff, true);
        });
        document.getElementById('conflictReapplyBtn')?.addEventListener('click', () => {
          if (!latest?.revisionId) return;
          if (!window.confirm('Reapply your local tab changes on top of the latest server revision?')) return;
          currentDraftRevisionId = latest.revisionId;
          setBanner('info', `Base updated to latest draft. Click <strong>Save Current Tab</strong> to submit your edits.`);
          setStatus('Ready to resubmit', true);
        });
        return;
      }
      const msg = error instanceof ApiError ? error.message : 'Server draft save failed.';
      setBanner('error', `${escapeHtml(msg)} Your edits remain safely in memory.`);
      setStatus('Save failed (edits kept)', true);
      showToast(msg);
    } finally {
      if (saveBtn) saveBtn.textContent = 'Save Current Tab';
      syncActionButtons();
    }
  });

  document.getElementById('exportJsonBtn')?.addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `domain-expanders-cms-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Exported CMS JSON backup.');
  });

  document.getElementById('importJsonInput')?.addEventListener('change', async (e) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text()) as Partial<CmsState>;
      const defaults = getDefaultCmsState();
      state = saveCmsState({
        services: Array.isArray(parsed.services) ? parsed.services : defaults.services,
        projects: Array.isArray(parsed.projects) ? parsed.projects : defaults.projects,
        pipeline: Array.isArray(parsed.pipeline) ? parsed.pipeline : defaults.pipeline,
        team: Array.isArray(parsed.team) ? parsed.team : defaults.team,
        testimonials: Array.isArray(parsed.testimonials) ? parsed.testimonials : defaults.testimonials,
        faqs: Array.isArray(parsed.faqs) ? parsed.faqs : defaults.faqs,
        advisorKb: Array.isArray(parsed.advisorKb) ? parsed.advisorKb : defaults.advisorKb,
        updatedAt: new Date().toISOString(),
      });
      renderEditor();
      updateCounts();
      setStatus('Imported & saved', false);
      showToast('Imported CMS JSON successfully.');
    } catch {
      showToast('Invalid JSON file. Please check the format.');
    }
  });

  document.getElementById('resetBtn')?.addEventListener('click', async () => {
    if (!window.confirm('Reset all CMS data and uploaded photos back to default?')) return;
    await clearAllTeamPhotos().catch(() => undefined);
    state = resetCmsState();
    await Promise.all([hydrateAdminTeamPhotos(), hydrateAdminProjectPhotos()]);
    renderEditor();
    updateCounts();
    setStatus('Reset to defaults', false);
    showToast('CMS reset to default site data.');
  });

  window.addEventListener('beforeunload', (e) => {
    if (dirty) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
}

document.addEventListener('DOMContentLoaded', () => {
  initGate(startCms);
});
