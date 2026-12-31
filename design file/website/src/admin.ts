import {
  getDefaultCmsState,
  loadCmsState,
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
  saveTeamPhoto,
  stableTeamPhotoKey,
  teamPhotoKey,
} from './data/imageStore';
import type { ServiceItem } from './types';
import { ApiError, apiRequest, setUnauthorizedHandler } from './utils/api';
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

let state: CmsState = loadCmsState();
let activeTab: TabKey = 'services';
let dirty = false;

function setStatus(text: string, isDirty = false): void {
  dirty = isDirty;
  const el = document.getElementById('saveStatus');
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('is-dirty', isDirty);
}

function updateCounts(): void {
  (Object.keys(TAB_META) as TabKey[]).forEach((key) => {
    const el = document.getElementById(`count-${key}`);
    if (el) el.textContent = String(state[key].length);
  });
}

function persist(toastMsg = 'All changes saved live to browser storage.'): void {
  state = saveCmsState(state);
  updateCounts();
  setStatus(`Saved ${new Date(state.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`, false);
  showToast(toastMsg);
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

async function hydrateAdminTeamPhotos(): Promise<void> {
  for (const url of photoPreviewUrls.values()) {
    URL.revokeObjectURL(url);
  }
  photoPreviewUrls.clear();

  for (let i = 0; i < state.team.length; i += 1) {
    const m = state.team[i];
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
      setStatus('Unsaved changes', true);
    });
  });

  // Per-member full-quality image upload & remove handlers (IndexedDB)
  editor.querySelectorAll<HTMLInputElement>('[data-photo-idx]').forEach((fileInput) => {
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      const idx = Number(fileInput.dataset.photoIdx);
      const member = state.team[idx];
      if (!file || !member) return;
      try {
        if (!member.id) {
          member.id = `member-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        }
        await saveTeamPhoto(stableTeamPhotoKey(member, idx), file);
        delete member.photoUrl;
        await hydrateAdminTeamPhotos();
        renderEditor();
        setStatus('Unsaved changes', true);
        showToast(`Full-quality photo saved for ${member.name}.`);
      } catch {
        showToast('Could not save that image to browser storage.');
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
      await hydrateAdminTeamPhotos();
      renderEditor();
      setStatus('Unsaved changes', true);
      showToast(`Photo removed for ${member.name}.`);
    });
  });

  // Per-project full-quality image upload & remove handlers (IndexedDB)
  editor.querySelectorAll<HTMLInputElement>('[data-project-photo-idx]').forEach((fileInput) => {
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      const idx = Number(fileInput.dataset.projectPhotoIdx);
      const project = state.projects[idx];
      if (!file || !project) return;
      try {
        await saveTeamPhoto(projectPhotoKey(project.id, idx), file);
        delete project.imageUrl;
        await hydrateAdminProjectPhotos();
        renderEditor();
        showToast(`Full-quality image saved for ${project.title}.`);
      } catch {
        showToast('Could not save that image to browser storage.');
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
      await hydrateAdminProjectPhotos();
      renderEditor();
      setStatus('Unsaved changes', true);
      showToast(`Image removed for ${project.title}.`);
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

      setStatus('Unsaved changes', true);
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
  setStatus('Unsaved changes', true);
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

function renderStaffBadge(user: StaffProfile | null): void {
  const pill = document.getElementById('staffIdentityPill');
  const publishBtn = document.getElementById('publishDraftBtn') as HTMLButtonElement | null;
  if (publishBtn) {
    publishBtn.hidden = !user || !user.permissions.includes('cms:publish');
  }
  if (!pill) return;
  if (!user) {
    pill.hidden = true;
    pill.textContent = '';
    return;
  }
  pill.hidden = false;
  pill.textContent = `${user.displayName} (${user.roles.join(', ')})`;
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

let initialized = false;

function startCms(user: StaffProfile): void {
  renderStaffBadge(user);
  if (initialized) return;
  initialized = true;
  updateCounts();
  void Promise.all([hydrateAdminTeamPhotos(), hydrateAdminProjectPhotos()]).then(() => {
    if (activeTab === 'team') renderEditor();
  });
  renderEditor();
  setStatus(`Saved ${new Date(state.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`, false);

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
      document.querySelectorAll('[data-tab]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      activeTab = (btn.dataset.tab as TabKey) || 'services';
      renderEditor();
    });
  });

  document.getElementById('addItemBtn')?.addEventListener('click', addNewItem);
  document.getElementById('exportPhotosBtn')?.addEventListener('click', async () => {
    try {
      const entries = await exportAllPhotos();
      const summary = {
        exportedAt: new Date().toISOString(),
        origin: window.location.origin,
        count: entries.length,
        photos: entries.map((e) => ({
          key: e.key,
          mimeType: e.mimeType,
          sizeBytes: e.sizeBytes,
        })),
      };
      const blob = new Blob([JSON.stringify(summary, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `domain-expanders-photos-manifest-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast(`Exported manifest for ${entries.length} local photo(s).`);
    } catch {
      showToast('Unable to export IndexedDB photos.');
    }
  });

  document.getElementById('publishDraftBtn')?.addEventListener('click', async () => {
    if (!currentDraftRevisionId) {
      showToast('Save a draft to the server first before publishing.');
      return;
    }
    try {
      await apiRequest(`/admin/revisions/${encodeURIComponent(currentDraftRevisionId)}/publish`, {
        method: 'POST',
      });
      setStatus('Published', false);
      showToast('Revision published live.');
    } catch (error) {
      showToast(error instanceof ApiError ? error.message : 'Unable to publish draft.');
    }
  });

  document.getElementById('saveAllBtn')?.addEventListener('click', async () => {
    if (!currentStaff) {
      persist();
      return;
    }
    try {
      const res = await apiRequest<{ revisionId: string }>(`/admin/${activeTab}`, {
        method: 'PUT',
        body: {
          baseRevision: currentDraftRevisionId,
          items: state[activeTab],
          changeSummary: `Saved ${activeTab} from Admin Studio`,
        },
      });
      currentDraftRevisionId = res.revisionId;
      state = saveCmsState(state);
      updateCounts();
      setStatus('Draft saved', false);
      showToast(`Saved ${TAB_META[activeTab].title} as a draft revision.`);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setStatus('Conflict — refresh draft', true);
        showToast('Another editor updated this collection. Refresh before resubmitting.');
        return;
      }
      // Keep local edits safe and surface clearly when backend storage is not wired yet.
      persist('Saved locally (server draft sync unavailable).');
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
