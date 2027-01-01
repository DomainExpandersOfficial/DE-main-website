import {
  fetchAdminDraftSite,
  getDefaultCmsState,
  type CmsState,
} from './data/cmsStore';
import {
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
import {
  applyReconciliationDecisions,
  captureImportPreviewSnapshot,
  compareResetDraftVerification,
  conflictKey,
  diffImportPreviewSnapshot,
  parseAndValidateImportArchive,
  reconcileAllCollections,
  rewriteContentWithRestoredMedia,
  TabEditTracker,
  type CollectionName,
  type GenericItem,
  type ImportPreviewSnapshot,
  type MergeConflict,
  type MultiCollectionReconcileResult,
  type TabBaselineEntry,
} from './utils/editorialIntegrity';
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
const editTracker = new TabEditTracker();
const tabBaseline = new Map<TabKey, TabBaselineEntry>();
let pendingReconcile: MultiCollectionReconcileResult | null = null;
let pendingServerSnapshot: { content: CmsState; revisionId: string | null; revisionNumber: number | null } | null = null;
let savingInFlight = false;
let reconcilingConflict = false;
let restoringImport = false;
let unverifiedReset = false;
let resetRequestSeq = 0;
let importPreviewSeq = 0;
let draftLoading = false;
let draftLoadFailed = false;
let draftLoadedForUserId: string | null = null;
let activeRevisionId: string | null = null;
const SITE_KEY = 'default';

function invalidateImportPreview(): void {
  importPreviewSeq += 1;
}

function captureBaselinesFromState(src: CmsState, revisionId: string | null): void {
  (Object.keys(TAB_META) as TabKey[]).forEach((key) => {
    tabBaseline.set(key, {
      items: structuredClone(src[key]) as unknown as GenericItem[],
      revisionId,
      editVersion: editTracker.getVersion(key),
    });
  });
}

function markTabDirty(tab: TabKey = activeTab): void {
  editTracker.markEdited(tab);
  dirty = editTracker.dirtyCount() > 0;
  setStatus(`Unsaved (${editTracker.dirtyCount()} tab${editTracker.dirtyCount() === 1 ? '' : 's'})`, true);
  syncActionButtons();
}

function clearTabDirty(tab: TabKey, submittedVersion: number): boolean {
  const cleared = editTracker.markSaveSucceeded(tab, submittedVersion);
  dirty = editTracker.dirtyCount() > 0;
  syncActionButtons();
  return cleared;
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
  const resetBtn = document.getElementById('resetBtn') as HTMLButtonElement | null;
  const importInput = document.getElementById('importJsonInput') as HTMLInputElement | null;
  const editorEl = document.getElementById('adminEditor');
  const hasUnresolvedConflict = pendingReconcile !== null;
  const locked = draftLoading || draftLoadFailed || savingInFlight || reconcilingConflict || restoringImport;

  // Block Save while saving, reconciling, restoring, or unresolved conflict remains (R3-01, R4-01, 1D, 1H).
  if (saveBtn) saveBtn.disabled = locked || hasUnresolvedConflict;
  if (addBtn) addBtn.disabled = locked;
  if (resetBtn) resetBtn.disabled = locked || hasUnresolvedConflict;
  if (importInput) importInput.disabled = locked || hasUnresolvedConflict;
  if (editorEl) {
    // Lock editable fields while restoring an import/reset draft (R4-01, 1.4).
    if (restoringImport) editorEl.setAttribute('inert', '');
    else editorEl.removeAttribute('inert');
  }
  if (publishBtn) {
    const canPublish = Boolean(currentStaff?.permissions.includes('cms:publish'));
    publishBtn.hidden = !canPublish;
    // Block publishing while any collection has unsaved edits, save/merge/restore is pending, unverified reset occurred, or conflicts exist (NEW-02, R3-01, R4-01, R4-02).
    publishBtn.disabled = locked || hasUnresolvedConflict || unverifiedReset || editTracker.dirtyCount() > 0 || !currentDraftRevisionId;
    publishBtn.title = unverifiedReset
      ? 'Reconcile and reload the unverified reset draft before publishing.'
      : hasUnresolvedConflict
        ? 'Resolve all pending conflicts before publishing.'
        : editTracker.dirtyCount() > 0
          ? 'Save all edited tabs before publishing.'
          : '';
  }
}

function setStatus(text: string, isDirty = false): void {
  dirty = isDirty || editTracker.dirtyCount() > 0;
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
        invalidateImportPreview();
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
        invalidateImportPreview();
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
let activeMfaGateReset: ((opts?: { clearSetupGuidance?: boolean }) => void) | null = null;

function normalizeGateEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

function showGatePreservingEdits(message: string): void {
  const gate = document.getElementById('adminGate');
  const app = document.getElementById('adminApp');
  const desc = document.getElementById('gateDesc');
  const err = document.getElementById('gateError');
  const emailInput = document.getElementById('gateEmail') as HTMLInputElement | null;
  const input = document.getElementById('gateInput') as HTMLInputElement | null;
  if (!gate || !app) return;

  currentStaff = null;
  renderStaffBadge(null);
  app.hidden = true;
  gate.hidden = false;

  if (activeMfaGateReset) {
    activeMfaGateReset({ clearSetupGuidance: true });
  }
  if (desc) {
    desc.textContent = dirty
      ? `${message} Your unsaved edits are preserved in memory — sign in again to continue.`
      : message;
  }
  if (err) {
    err.hidden = true;
    err.textContent = '';
  }
  (emailInput?.offsetParent !== null ? emailInput : input)?.focus();
}

function initGate(onUnlock: (user: StaffProfile) => void): void {
  const gate = document.getElementById('adminGate');
  const app = document.getElementById('adminApp');
  const form = document.getElementById('adminGateForm');
  const passwordMode = document.getElementById('gatePasswordMode');
  const tokenMode = document.getElementById('gateTokenMode');
  const toggleModeBtn = document.getElementById('toggleAuthModeBtn') as HTMLButtonElement | null;
  const emailInput = document.getElementById('gateEmail') as HTMLInputElement | null;
  const passwordInput = document.getElementById('gatePassword') as HTMLInputElement | null;
  const totpWrap = document.getElementById('gateTotpWrap');
  const totpInput = document.getElementById('gateTotp') as HTMLInputElement | null;
  const mfaSetupWrap = document.getElementById('gateMfaSetupWrap');
  const mfaQr = document.getElementById('gateMfaQr') as HTMLImageElement | null;
  const mfaSecret = document.getElementById('gateMfaSecret');
  const setupMfaBtn = document.getElementById('setupMfaBtn') as HTMLButtonElement | null;
  const input = document.getElementById('gateInput') as HTMLInputElement | null;
  const submit = document.getElementById('gateSubmit') as HTMLButtonElement | null;
  const err = document.getElementById('gateError');
  if (!gate || !app || !form || !input || !submit || !err) return;

  let usingTokenMode = false;
  let pendingMfaFactorId: string | null = null;
  let pendingMfaEmail: string | null = null;
  let challengeMfaEmail: string | null = null;
  let activeEnrollEmail: string | null = null;
  let enrollRequestSeq = 0;
  let enrollAbortController: AbortController | null = null;
  // R10-01: Separate attempt counter for /auth/login, /auth/mfa/verify, and /auth/session.
  let loginAttemptSeq = 0;
  let activeLoginAttemptId: number | null = null;
  let loginAbortController: AbortController | null = null;
  let isSubmitting = false;
  let setupGuidanceVisible = false;

  const syncGateControls = () => {
    const enrollInFlight = enrollAbortController !== null;
    if (submit) {
      submit.disabled = isSubmitting;
      if (isSubmitting) {
        submit.textContent = pendingMfaFactorId && !usingTokenMode ? 'Verifying…' : 'Signing in…';
      } else {
        submit.textContent = pendingMfaFactorId && !usingTokenMode ? 'Verify MFA & Sign In' : 'Sign In';
      }
    }
    if (setupMfaBtn) {
      setupMfaBtn.hidden = usingTokenMode;
      setupMfaBtn.disabled = enrollInFlight || isSubmitting;
      setupMfaBtn.textContent = enrollInFlight ? 'Starting…' : 'Set up MFA';
    }
    // R10-01: Lock email & mode switch across ALL in-flight sign-in requests (not only pendingMfaFactorId).
    if (emailInput) {
      emailInput.disabled = isSubmitting && !usingTokenMode;
    }
    if (toggleModeBtn) {
      toggleModeBtn.disabled = isSubmitting;
    }
  };

  const invalidateActiveLoginAttempt = () => {
    if (activeLoginAttemptId === null && !loginAbortController) return;
    loginAttemptSeq += 1;
    if (loginAbortController) {
      loginAbortController.abort();
      loginAbortController = null;
    }
    activeLoginAttemptId = null;
    isSubmitting = false;
    syncGateControls();
  };

  // R9-01: Single centralized reset helper for account-specific MFA setup & challenge UI.
  // Never touches server-side factors, email input value, focus, unrelated errors, or unsaved CMS edits.
  const resetMfaSetup = (opts: { clearSetupGuidance?: boolean; invalidateLogin?: boolean } = {}) => {
    const clearSetupGuidance = opts.clearSetupGuidance ?? true;
    enrollRequestSeq += 1;
    if (enrollAbortController) {
      enrollAbortController.abort();
      enrollAbortController = null;
    }
    if (opts.invalidateLogin) {
      invalidateActiveLoginAttempt();
    }
    activeEnrollEmail = null;
    pendingMfaFactorId = null;
    pendingMfaEmail = null;
    challengeMfaEmail = null;
    if (totpWrap) totpWrap.hidden = true;
    if (totpInput) {
      totpInput.value = '';
      totpInput.removeAttribute('aria-invalid');
    }
    if (mfaSetupWrap) mfaSetupWrap.hidden = true;
    if (mfaQr) mfaQr.removeAttribute('src');
    if (mfaSecret) mfaSecret.textContent = '';
    if (clearSetupGuidance && setupGuidanceVisible) {
      err.hidden = true;
      err.textContent = '';
      setupGuidanceVisible = false;
    }
    syncGateControls();
  };
  activeMfaGateReset = (opts) => resetMfaSetup({ ...opts, invalidateLogin: true });

  const handleAccountChanged = () => {
    if (activeLoginAttemptId !== null) {
      invalidateActiveLoginAttempt();
    }
    const currentEmail = normalizeGateEmail(emailInput?.value ?? '');
    const trackedOwner = pendingMfaEmail ?? activeEnrollEmail ?? challengeMfaEmail;
    if (trackedOwner !== null && currentEmail !== trackedOwner) {
      resetMfaSetup({ clearSetupGuidance: true });
      return;
    }
    if (currentEmail.length === 0 && (pendingMfaFactorId || activeEnrollEmail || (totpWrap && !totpWrap.hidden))) {
      resetMfaSetup({ clearSetupGuidance: true });
    }
  };

  emailInput?.addEventListener('input', handleAccountChanged);
  emailInput?.addEventListener('change', handleAccountChanged);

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

  // Switch between Email/Password (+MFA) and raw Identity Provider Token fallback.
  toggleModeBtn?.addEventListener('click', () => {
    if (isSubmitting) return;
    usingTokenMode = !usingTokenMode;
    if (passwordMode) passwordMode.hidden = usingTokenMode;
    if (tokenMode) tokenMode.hidden = !usingTokenMode;
    toggleModeBtn.textContent = usingTokenMode ? 'Use email & password' : 'Use token instead';
    err.hidden = true;
    err.textContent = '';
    setupGuidanceVisible = false;
    resetMfaSetup({ clearSetupGuidance: false, invalidateLogin: true });
    (usingTokenMode ? input : emailInput)?.focus();
  });

  // Start real Supabase TOTP MFA enrollment (user enters password directly in browser).
  setupMfaBtn?.addEventListener('click', async () => {
    if (usingTokenMode || enrollAbortController || isSubmitting) return;
    const rawEmail = (emailInput?.value ?? '').trim();
    const reqEmail = normalizeGateEmail(rawEmail);
    const password = passwordInput?.value ?? '';
    if (!rawEmail || !rawEmail.includes('@')) {
      setupGuidanceVisible = false;
      err.textContent = 'Enter your email first to set up MFA.';
      err.hidden = false;
      emailInput?.focus();
      return;
    }
    if (!password) {
      setupGuidanceVisible = false;
      err.textContent = 'Enter your password first to set up MFA.';
      err.hidden = false;
      passwordInput?.focus();
      return;
    }

    resetMfaSetup({ clearSetupGuidance: false });
    err.hidden = true;
    err.textContent = '';
    setupGuidanceVisible = false;

    const reqSeq = ++enrollRequestSeq;
    const controller = new AbortController();
    enrollAbortController = controller;
    activeEnrollEmail = reqEmail;
    syncGateControls();

    const isStillCurrent = () =>
      reqSeq === enrollRequestSeq &&
      !usingTokenMode &&
      normalizeGateEmail(emailInput?.value ?? '') === reqEmail;

    try {
      const enrolled = await apiRequest<{
        factorId: string;
        qrCode: string;
        secret: string;
        uri: string;
      }>('/auth/mfa/enroll', {
        method: 'POST',
        body: { email: rawEmail, password },
        signal: controller.signal,
      });
      if (!isStillCurrent()) return;

      pendingMfaFactorId = enrolled.factorId;
      pendingMfaEmail = reqEmail;
      if (mfaQr) {
        mfaQr.src = enrolled.qrCode.startsWith('data:image/')
          ? enrolled.qrCode
          : `data:image/svg+xml;charset=utf-8,${encodeURIComponent(enrolled.qrCode)}`;
      }
      if (mfaSecret) mfaSecret.textContent = enrolled.secret;
      if (mfaSetupWrap) mfaSetupWrap.hidden = false;
      if (totpWrap) totpWrap.hidden = false;
      err.textContent = 'Scan the QR code in Google Authenticator / Authy, then enter the 6-digit code.';
      err.hidden = false;
      setupGuidanceVisible = true;
      syncGateControls();
      totpInput?.focus();
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      if (!isStillCurrent()) return;
      setupGuidanceVisible = false;
      err.textContent =
        error instanceof ApiError ? error.message : 'Unable to start MFA setup.';
      err.hidden = false;
    } finally {
      if (reqSeq === enrollRequestSeq) {
        enrollAbortController = null;
        activeEnrollEmail = null;
        syncGateControls();
      }
    }
  });

  // Show / Hide password toggle (accessible)
  const togglePasswordBtn = document.getElementById('togglePasswordBtn');
  togglePasswordBtn?.addEventListener('click', () => {
    if (!passwordInput) return;
    const isHidden = passwordInput.type === 'password';
    passwordInput.type = isHidden ? 'text' : 'password';
    togglePasswordBtn.textContent = isHidden ? 'Hide' : 'Show';
    togglePasswordBtn.setAttribute('aria-pressed', String(isHidden));
    togglePasswordBtn.setAttribute('aria-label', isHidden ? 'Hide password' : 'Show password');
    passwordInput.focus();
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
    if (isSubmitting || enrollAbortController !== null) return;
    err.hidden = true;
    setupGuidanceVisible = false;
    emailInput?.removeAttribute('aria-invalid');
    passwordInput?.removeAttribute('aria-invalid');
    totpInput?.removeAttribute('aria-invalid');
    input.removeAttribute('aria-invalid');

    // Capture form values & attempt ownership BEFORE disabling controls.
    const attemptMode = usingTokenMode;
    const rawEmail = (emailInput?.value ?? '').trim();
    const attemptEmail = normalizeGateEmail(rawEmail);
    const password = passwordInput?.value ?? '';
    const totpCode = (totpInput?.value ?? '').trim();
    const idToken = input.value.trim();

    if (attemptMode) {
      if (idToken.length < 10) {
        err.textContent = 'Please enter a valid sign-in token.';
        err.hidden = false;
        input.setAttribute('aria-invalid', 'true');
        input.focus();
        return;
      }
    } else {
      if (!rawEmail || !rawEmail.includes('@')) {
        err.textContent = 'Please enter a valid staff email address.';
        err.hidden = false;
        emailInput?.setAttribute('aria-invalid', 'true');
        emailInput?.focus();
        return;
      }
      if (!password) {
        err.textContent = 'Please enter your password.';
        err.hidden = false;
        passwordInput?.setAttribute('aria-invalid', 'true');
        passwordInput?.focus();
        return;
      }
      if (pendingMfaFactorId) {
        if (pendingMfaEmail !== attemptEmail) {
          resetMfaSetup({ clearSetupGuidance: false });
          err.textContent = 'Account changed. Sign in or start MFA setup again for this email.';
          err.hidden = false;
          emailInput?.focus();
          return;
        }
        if (!/^[0-9]{6}$/.test(totpCode)) {
          err.textContent = 'Enter the 6-digit code from your authenticator app to finish MFA setup.';
          err.hidden = false;
          totpInput?.setAttribute('aria-invalid', 'true');
          totpInput?.focus();
          return;
        }
      } else if (totpCode && !/^[0-9]{6}$/.test(totpCode)) {
        err.textContent = 'Enter the 6-digit code from your authenticator app.';
        err.hidden = false;
        totpInput?.setAttribute('aria-invalid', 'true');
        totpInput?.focus();
        return;
      }
    }

    const attemptId = ++loginAttemptSeq;
    const controller = new AbortController();
    activeLoginAttemptId = attemptId;
    loginAbortController = controller;
    isSubmitting = true;
    syncGateControls();

    const isCurrentAttempt = () =>
      attemptId === loginAttemptSeq &&
      activeLoginAttemptId === attemptId &&
      usingTokenMode === attemptMode &&
      (attemptMode || normalizeGateEmail(emailInput?.value ?? '') === attemptEmail);

    try {
      if (attemptMode) {
        const res = await apiRequest<MeResponse>('/auth/session', {
          method: 'POST',
          body: { idToken },
          signal: controller.signal,
        });
        if (!isCurrentAttempt()) return;
        input.value = '';
        resetMfaSetup({ clearSetupGuidance: true });
        showApp(res.user);
        if (dirty) showToast('Signed back in — unsaved edits preserved.');
        return;
      }

      if (pendingMfaFactorId) {
        const verified = await apiRequest<MeResponse>('/auth/mfa/verify', {
          method: 'POST',
          body: { email: rawEmail, password, factorId: pendingMfaFactorId, totpCode },
          signal: controller.signal,
        });
        if (!isCurrentAttempt()) return;
        resetMfaSetup({ clearSetupGuidance: true });
        if (passwordInput) passwordInput.value = '';
        showApp(verified.user);
        showToast('Authenticator MFA enabled and verified (AAL2).');
        return;
      }

      const payload: { email: string; password: string; totpCode?: string } = {
        email: rawEmail,
        password,
      };
      if (totpCode) payload.totpCode = totpCode;

      const res = await apiRequest<
        MeResponse | { mfaRequired: true; enrolled: boolean; message?: string }
      >('/auth/login', {
        method: 'POST',
        body: payload,
        signal: controller.signal,
      });
      if (!isCurrentAttempt()) return;

      if ('mfaRequired' in res && res.mfaRequired) {
        // Existing enrolled authenticator challenge: code prompt only (never QR setup panel).
        challengeMfaEmail = attemptEmail;
        if (mfaSetupWrap) mfaSetupWrap.hidden = true;
        if (totpWrap) totpWrap.hidden = false;
        err.textContent = res.message || 'Enter the 6-digit code from your authenticator app.';
        err.hidden = false;
        setupGuidanceVisible = true;
        totpInput?.focus();
        return;
      }

      resetMfaSetup({ clearSetupGuidance: true });
      if (passwordInput) passwordInput.value = '';
      showApp((res as MeResponse).user);
      if (dirty) {
        showToast('Signed back in — unsaved edits preserved.');
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      if (!isCurrentAttempt()) return;
      const msg =
        error instanceof ApiError
          ? error.message
          : 'Unable to sign in right now. Please try again.';
      err.textContent = msg;
      err.hidden = false;
      setupGuidanceVisible = false;
      // Release controls before focusing the target input so focus succeeds cleanly.
      activeLoginAttemptId = null;
      loginAbortController = null;
      isSubmitting = false;
      syncGateControls();
      if (attemptMode) {
        input.setAttribute('aria-invalid', 'true');
        input.select();
      } else if (totpWrap && !totpWrap.hidden) {
        totpInput?.setAttribute('aria-invalid', 'true');
        totpInput?.select();
      } else {
        passwordInput?.setAttribute('aria-invalid', 'true');
        passwordInput?.focus();
      }
    } finally {
      if (activeLoginAttemptId === attemptId) {
        activeLoginAttemptId = null;
        loginAbortController = null;
        isSubmitting = false;
        syncGateControls();
      }
    }
  });
}

async function loadServerDraft(user: StaffProfile, forceReload = false): Promise<void> {
  // Discard prior-user unsaved edits on account change (A1.4).
  if (draftLoadedForUserId && draftLoadedForUserId !== user.id) {
    editTracker.resetAll();
    tabBaseline.clear();
    pendingReconcile = null;
    pendingServerSnapshot = null;
    reconcilingConflict = false;
    invalidateImportPreview();
    dirty = false;
    currentDraftRevisionId = null;
    activeRevisionId = null;
    forceReload = true;
  }

  // Keep unsaved in-memory edits on same-user reauth (A1.4).
  if (!forceReload && draftLoadedForUserId === user.id && editTracker.dirtyCount() > 0) {
    setBanner(
      'info',
      `Re-authenticated. Your unsaved edits (${editTracker.dirtyCount()} tab${editTracker.dirtyCount() === 1 ? '' : 's'}) are preserved in memory.`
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

    editTracker.resetAll();
    pendingReconcile = null;
    pendingServerSnapshot = null;
    unverifiedReset = false;
    dirty = false;
    captureBaselinesFromState(state, currentDraftRevisionId);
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
        currentStaff.id,
        currentStaff.roles.includes('owner') || currentStaff.roles.includes('admin')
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

function renderConflictSummary(conflicts: MergeConflict[]): string {
  return conflicts
    .map((c) => {
      const key = escapeHtml(conflictKey(c));
      const scope = c.collection ? `${c.collection}` : 'collection';
      if (c.kind === 'order') {
        return `<li style="margin-bottom:6px;">
          <strong>${escapeHtml(scope)} list order</strong>
          — Yours: <code>${escapeHtml(c.localOrder.join(', '))}</code>
          | Server: <code>${escapeHtml(c.serverOrder.join(', '))}</code>
          <select data-conflict-choice="${key}" style="margin-left:6px;padding:2px 6px;">
            <option value="local">Use My Order</option>
            <option value="server">Use Server Order</option>
          </select>
        </li>`;
      }
      if (c.kind === 'delete_vs_edit') {
        return `<li style="margin-bottom:6px;">
          <strong>${escapeHtml(scope)}.${escapeHtml(c.id)}</strong> (deleted by ${c.deletedBy}, modified by ${c.deletedBy === 'local' ? 'server' : 'you'})
          <select data-conflict-choice="${key}" style="margin-left:6px;padding:2px 6px;">
            <option value="keep">Keep surviving item</option>
            <option value="delete">Confirm delete</option>
          </select>
        </li>`;
      }
      return `<li style="margin-bottom:6px;">
        <strong>${escapeHtml(scope)}.${escapeHtml(c.id)}.${escapeHtml(c.field)}</strong>
        — Base: <code>${escapeHtml(JSON.stringify(c.baseValue))}</code>
        | Yours: <code>${escapeHtml(JSON.stringify(c.localValue))}</code>
        | Server: <code>${escapeHtml(JSON.stringify(c.serverValue))}</code>
        <select data-conflict-choice="${key}" style="margin-left:6px;padding:2px 6px;">
          <option value="local">Use Mine</option>
          <option value="server">Use Server</option>
        </select>
      </li>`;
    })
    .join('');
}

function asCollectionMap(src: CmsState): Record<CollectionName, GenericItem[]> {
  const out = {} as Record<CollectionName, GenericItem[]>;
  (Object.keys(TAB_META) as TabKey[]).forEach((k) => {
    out[k] = src[k] as unknown as GenericItem[];
  });
  return out;
}

/**
 * R3-01 (1C, 1D, 1E, 1F): Reconciles EVERY collection against the latest server snapshot
 * before advancing currentDraftRevisionId. Both auto-merge and explicit field choices
 * share this exact path.
 */
function presentReconcileBanner(result: MultiCollectionReconcileResult, revisionLabel: string): void {
  pendingReconcile = result;
  syncActionButtons();

  const dirtyPlans = result.plans.filter((p) => p.kind !== 'clean_refresh');
  const dirtyNames = dirtyPlans.map((p) => p.collection).join(', ');

  if (!result.ok) {
    const details = result.ambiguousCollections
      .map((a) => `<li><strong>${escapeHtml(a.collection)}</strong>: ${escapeHtml(a.reason)}</li>`)
      .join('');
    setBanner(
      'error',
      `<strong>Save conflict (409) — Ambiguous IDs require manual resolution:</strong>` +
        `<ul style="margin:6px 0 8px 18px;padding:0;">${details}</ul>` +
        `<button type="button" id="conflictReloadBtn" class="btn btn-sm admin-btn-outline" style="margin-right:8px;">Discard Mine &amp; Reload Server</button>` +
        `<button type="button" id="conflictCancelBtn" class="btn btn-sm admin-btn-outline">Cancel</button>`
    );
    document.getElementById('conflictCancelBtn')?.addEventListener('click', () => {
      pendingReconcile = null;
      pendingServerSnapshot = null;
      setBanner(null, '');
      syncActionButtons();
    });
    document.getElementById('conflictReloadBtn')?.addEventListener('click', () => {
      if (currentStaff) void loadServerDraft(currentStaff, true);
    });
    setStatus('Conflict — ambiguous IDs', true);
    return;
  }

  const commitReconciledPlans = (choices: ReadonlyMap<string, string>) => {
    if (!pendingServerSnapshot || !pendingReconcile) return;

    // 1D: If any collection received another keystroke after the merge snapshot, recompute first.
    const editedSinceMerge = pendingReconcile.plans.some(
      (p) => editTracker.getVersion(p.collection) !== p.localEditVersionAtMerge
    );
    if (editedSinceMerge) {
      const recomputed = reconcileAllCollections(
        tabBaseline,
        asCollectionMap(state),
        asCollectionMap(pendingServerSnapshot.content),
        new Set(editTracker.dirtyTabs()),
        editTracker,
        pendingServerSnapshot.revisionId
      );
      presentReconcileBanner(recomputed, revisionLabel);
      showToast('New edits arrived during reconciliation — review updated merge before applying.');
      return;
    }

    const updatedTabs: string[] = [];
    for (const plan of pendingReconcile.plans) {
      if (plan.kind === 'clean_refresh') {
        (state as unknown as Record<TabKey, unknown>)[plan.collection] = structuredClone(plan.serverItems);
        tabBaseline.set(plan.collection, {
          items: structuredClone(plan.serverItems),
          revisionId: pendingReconcile.serverRevisionId,
          editVersion: editTracker.getVersion(plan.collection),
        });
        continue;
      }
      // Single shared applier for auto-merge & manual conflict choices (1E, 1F).
      const finalItems = applyReconciliationDecisions(plan, choices);
      (state as unknown as Record<TabKey, unknown>)[plan.collection] = finalItems;
      tabBaseline.set(plan.collection, {
        items: structuredClone(plan.serverItems),
        revisionId: pendingReconcile.serverRevisionId,
        editVersion: editTracker.markEdited(plan.collection),
      });
      updatedTabs.push(plan.collection);
    }

    // Advance the shared revision pointer ONLY after EVERY collection is reconciled (1D).
    currentDraftRevisionId = pendingReconcile.serverRevisionId;
    pendingReconcile = null;
    pendingServerSnapshot = null;
    renderEditor();
    updateCounts();
    syncActionButtons();
    setBanner(
      'info',
      `Reconciled ${escapeHtml(updatedTabs.join(', ') || 'tabs')} onto ${escapeHtml(revisionLabel)}. ` +
        `Click <strong>Save Current Tab</strong> for each modified tab to persist.`
    );
    setStatus(`Merged — save ${updatedTabs.length} tab${updatedTabs.length === 1 ? '' : 's'}`, true);
  };

  if (result.allConflicts.length === 0) {
    setBanner(
      'conflict',
      `<strong>Save conflict (409) — Clean 3-way merge across ${escapeHtml(dirtyNames)}:</strong> ` +
        `Another editor changed different fields/records. ${result.totalAutoMerged} independent change(s) can be preserved automatically.<br/>` +
        `<button type="button" id="conflictAutoMergeBtn" class="btn btn-sm btn-primary" style="margin-top:8px;margin-right:8px;">Apply Merged Draft &amp; Set Latest Base</button>` +
        `<button type="button" id="conflictReloadBtn" class="btn btn-sm admin-btn-outline" style="margin-top:8px;margin-right:8px;">Discard Mine &amp; Reload Server</button>` +
        `<button type="button" id="conflictCancelBtn" class="btn btn-sm admin-btn-outline" style="margin-top:8px;">Cancel</button>`
    );
    document.getElementById('conflictAutoMergeBtn')?.addEventListener('click', () => {
      commitReconciledPlans(new Map());
    });
  } else {
    setBanner(
      'conflict',
      `<strong>Save conflict (409) — ${result.allConflicts.length} conflict(s) across ${escapeHtml(dirtyNames)} require your choice:</strong>` +
        `<ul style="margin:6px 0 8px 18px;padding:0;">${renderConflictSummary(result.allConflicts)}</ul>` +
        `<button type="button" id="conflictApplyChoicesBtn" class="btn btn-sm btn-primary" style="margin-right:8px;">Apply Choices &amp; Set Latest Base</button>` +
        `<button type="button" id="conflictReloadBtn" class="btn btn-sm admin-btn-outline" style="margin-right:8px;">Discard Mine &amp; Reload</button>` +
        `<button type="button" id="conflictCancelBtn" class="btn btn-sm admin-btn-outline">Cancel</button>`
    );
    document.getElementById('conflictApplyChoicesBtn')?.addEventListener('click', () => {
      const bannerEl = document.getElementById('adminSyncBanner');
      const choices = new Map<string, string>();
      result.allConflicts.forEach((c) => {
        const key = conflictKey(c);
        const sel = bannerEl?.querySelector<HTMLSelectElement>(`[data-conflict-choice="${key}"]`);
        if (sel) choices.set(key, sel.value);
      });
      commitReconciledPlans(choices);
    });
  }

  document.getElementById('conflictCancelBtn')?.addEventListener('click', () => {
    pendingReconcile = null;
    pendingServerSnapshot = null;
    setBanner(null, '');
    setStatus('Conflict cancelled (previous state kept)', editTracker.dirtyCount() > 0);
    syncActionButtons();
  });
  document.getElementById('conflictReloadBtn')?.addEventListener('click', () => {
    if (currentStaff) void loadServerDraft(currentStaff, true);
  });
  setStatus('Conflict — review changes', true);
}

  document.getElementById('publishDraftBtn')?.addEventListener('click', async () => {
    if (!currentStaff) return;
    if (unverifiedReset) {
      showToast('Publish blocked: reload and verify the unverified reset draft first.');
      return;
    }
    if (savingInFlight || reconcilingConflict || restoringImport || pendingReconcile !== null) {
      showToast('Resolve pending saves, conflicts, or restores before publishing.');
      return;
    }
    if (editTracker.dirtyCount() > 0) {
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
      if (error instanceof ApiError && error.status === 0 && currentStaff) {
        await loadServerDraft(currentStaff, true);
      }
    } finally {
      syncActionButtons();
    }
  });

  document.getElementById('saveAllBtn')?.addEventListener('click', async () => {
    if (!currentStaff || draftLoading || draftLoadFailed || savingInFlight || reconcilingConflict || restoringImport || pendingReconcile !== null) return;
    const userAtStart = currentStaff.id;
    const tabToSave = activeTab;
    // NEW-02: Capture edit counter and copy BEFORE sending request.
    const submittedEditVersion = editTracker.getVersion(tabToSave);
    const itemsToSave = structuredClone(state[tabToSave]);
    const saveBtn = document.getElementById('saveAllBtn') as HTMLButtonElement | null;
    savingInFlight = true;
    syncActionButtons();
    if (saveBtn) saveBtn.textContent = 'Saving…';

    try {
      const res = await apiRequest<{ revisionId: string; revisionNumber: number }>(`/admin/${tabToSave}`, {
        method: 'PUT',
        body: {
          baseRevision: currentDraftRevisionId,
          items: itemsToSave,
          changeSummary: `Saved ${tabToSave} from Admin Studio`,
        },
      });
      // Ignore late response if account switched while request was in flight (NEW-02).
      if (currentStaff?.id !== userAtStart) return;

      currentDraftRevisionId = res.revisionId;
      tabBaseline.set(tabToSave, {
        items: structuredClone(itemsToSave) as unknown as GenericItem[],
        revisionId: res.revisionId,
        editVersion: submittedEditVersion,
      });
      const cleared = clearTabDirty(tabToSave, submittedEditVersion);
      setBanner(null, '');
      if (cleared) {
        setStatus(`Draft saved · rev-${res.revisionNumber}`, editTracker.dirtyCount() > 0);
        showToast(`Saved ${TAB_META[tabToSave].title} as draft rev-${res.revisionNumber}.`);
      } else {
        // A newer edit happened while this save was in flight — keep dirty & publish disabled!
        setStatus(`Saved earlier edit · unsaved changes remain`, true);
        showToast(`rev-${res.revisionNumber} saved — your newer edits are still unsaved. Save again.`);
      }
    } catch (error) {
      if (currentStaff?.id !== userAtStart) return;
      if (error instanceof ApiError && error.status === 409) {
        // R3-01 (1C, 1D): Reconcile EVERY collection against the latest server copy before advancing baseRevision.
        reconcilingConflict = true;
        syncActionButtons();
        try {
          const latest = await fetchAdminDraftSite().catch(() => null);
          if (currentStaff?.id !== userAtStart) return;
          if (!latest?.content) {
            setBanner('error', 'Save conflict (409), and the latest draft could not be loaded. Your edits and revision base remain intact.');
            setStatus('Conflict — retry load', true);
            return;
          }
          // Ensure the tab that triggered 409 is included in dirty set.
          const dirtySet = new Set(editTracker.dirtyTabs());
          dirtySet.add(tabToSave);
          pendingServerSnapshot = {
            content: latest.content,
            revisionId: latest.revisionId,
            revisionNumber: latest.revisionNumber,
          };
          const reconciled = reconcileAllCollections(
            tabBaseline,
            asCollectionMap(state),
            asCollectionMap(latest.content),
            dirtySet,
            editTracker,
            latest.revisionId
          );
          presentReconcileBanner(reconciled, `rev-${latest.revisionNumber ?? 'latest'}`);
          return;
        } finally {
          reconcilingConflict = false;
          syncActionButtons();
        }
      }
      if (error instanceof ApiError && error.status === 0) {
        // 1H: After a timeout/network drop, reload the working revision before retrying.
        setBanner(
          'error',
          `Save timed out or lost connection. Your edits remain in memory — reload the working revision before retrying. ` +
            `<button type="button" id="reloadAfterTimeoutBtn" class="btn btn-sm admin-btn-outline" style="margin-left:8px;">Reload Server Revision</button>`
        );
        document.getElementById('reloadAfterTimeoutBtn')?.addEventListener('click', () => {
          if (currentStaff) void loadServerDraft(currentStaff, true);
        });
        setStatus('Save timeout — reload before retry', true);
        return;
      }
      const msg = error instanceof ApiError ? error.message : 'Server draft save failed.';
      setBanner('error', `${escapeHtml(msg)} Your edits remain safely in memory.`);
      setStatus('Save failed (edits kept)', true);
      showToast(msg);
    } finally {
      savingInFlight = false;
      if (saveBtn) saveBtn.textContent = 'Save Current Tab';
      syncActionButtons();
    }
  });

  // NEW-07: Export server-verified cloud media manifest (storage keys + SHA-256, never expiring URLs).
  document.getElementById('exportCloudManifestBtn')?.addEventListener('click', async () => {
    if (!currentDraftRevisionId) {
      showToast('Load or save a server revision first.');
      return;
    }
    try {
      const manifest = await apiRequest<{ status: string; counts: { cloudAssets: number; missingAssets: number }; verificationFailures: unknown[] }>(
        `/admin/revisions/${encodeURIComponent(currentDraftRevisionId)}/media-manifest?verifyStorage=true`
      );
      const blob = new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `domain-expanders-cloud-manifest-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast(
        manifest.status === 'complete'
          ? `Cloud manifest verified (${manifest.counts.cloudAssets} asset(s)).`
          : `Cloud manifest INCOMPLETE (${manifest.counts.missingAssets} missing, ${manifest.verificationFailures.length} failed verification).`
      );
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : 'Unable to export cloud media manifest.');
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

  // NEW-01 / R3-03 / R3-02 / R4-01: Strict archive validation, snapshot-bound preview,
  // post-preview edit recheck before first write, photo upload/finalize with checkpointed retry, and atomic draft import.
  const importAssetCheckpoints = new Map<string, { mediaId: string; url: string }>();

  document.getElementById('importJsonInput')?.addEventListener('change', async (e) => {
    const inputEl = e.target as HTMLInputElement;
    const file = inputEl.files?.[0];
    if (!file || !currentStaff || restoringImport || savingInFlight || reconcilingConflict || pendingReconcile !== null) {
      inputEl.value = '';
      return;
    }
    const thisPreviewSeq = ++importPreviewSeq;
    const userAtSelection = currentStaff.id;
    try {
      const rawText = await file.text();
      const result = await parseAndValidateImportArchive(rawText, state);
      // R4-01 (1.2): Ignore late validation results from superseded archive selections or user changes.
      if (thisPreviewSeq !== importPreviewSeq || currentStaff?.id !== userAtSelection) {
        return;
      }
      if (!result.ok) {
        setBanner(
          'error',
          `<strong>${escapeHtml(result.error)}</strong>` +
            `<ul style="margin:6px 0 0 18px;padding:0;">${result.details.slice(0, 10).map((d) => `<li>${escapeHtml(d)}</li>`).join('')}</ul>`
        );
        showToast(result.error);
        return;
      }

      const { diff, content, format, photoBindings, packageId } = result;
      let activeSnapshot: ImportPreviewSnapshot = captureImportPreviewSnapshot({
        previewSeq: thisPreviewSeq,
        packageId,
        userId: userAtSelection,
        siteKey: SITE_KEY,
        baseRevisionId: currentDraftRevisionId,
        tracker: editTracker,
      });

      const renderPreviewBanner = (
        opts: { errorHtml?: string; isConflict?: boolean; staleReasons?: string[] } = {}
      ) => {
        const { errorHtml, isConflict = false, staleReasons = [] } = opts;
        const baseLabel = activeSnapshot.baseRevisionId
          ? escapeHtml(activeSnapshot.baseRevisionId)
          : 'initial draft (none)';
        const dirtyNow = editTracker.dirtyTabs();
        const requireOverwriteConfirm = dirtyNow.length > 0 || staleReasons.length > 0;
        const extraMediaNote =
          diff.cloudMediaRefsCount || diff.externalMediaRefsCount
            ? ` (${diff.cloudMediaRefsCount} cloud ref(s), ${diff.externalMediaRefsCount} external URL(s))`
            : '';
        const staleHtml =
          staleReasons.length > 0
            ? `<div style="margin-bottom:6px;"><strong>Preview invalidated — editor changed after preview:</strong><ul style="margin:4px 0 0 18px;padding:0;">${staleReasons.map((r) => `<li>${escapeHtml(r)}</li>`).join('')}</ul></div>`
            : '';

        setBanner(
          errorHtml || staleReasons.length > 0 ? 'error' : 'info',
          staleHtml +
            (errorHtml ? `${errorHtml}<div style="margin-top:8px;"></div>` : '') +
            `<strong>Archive validated (${format.toUpperCase()}) → Destination: Server Working Draft (base: <code>${baseLabel}</code>):</strong><br/>` +
            `${diff.addedIds.length} added, ${diff.changedIds.length} changed, ${diff.removedIds.length} removed, ` +
            `${diff.photosCount} embedded photo(s) checksum- &amp; signature-verified${extraMediaNote}.` +
            (requireOverwriteConfirm
              ? `<label style="display:block;margin-top:8px;font-size:12px;"><input type="checkbox" id="confirmImportOverwriteChk" /> I confirm replacing my current editor work (${dirtyNow.length > 0 ? escapeHtml(dirtyNow.join(', ')) : 'latest preview state'}) with this draft import.</label>`
              : '') +
            `<div style="margin-top:8px;display:flex;flex-wrap:wrap;gap:8px;align-items:center;">` +
            (isConflict
              ? `<button type="button" id="reloadImportDraftBtn" class="btn btn-sm btn-primary">Reload Server Draft &amp; Re-Preview</button>`
              : `<button type="button" id="confirmImportDraftBtn" class="btn btn-sm btn-primary" ${requireOverwriteConfirm ? 'disabled' : ''}>${errorHtml ? 'Retry Import as Draft Revision' : 'Import as Draft Revision'}</button>`) +
            `<button type="button" id="cancelImportDraftBtn" class="btn btn-sm admin-btn-outline">Cancel</button>` +
            `<span id="importProgressNote" style="font-size:12px;color:#5a6a62;"></span>` +
            `</div>`
        );

        const overwriteChk = document.getElementById('confirmImportOverwriteChk') as HTMLInputElement | null;
        const confirmBtn = document.getElementById('confirmImportDraftBtn') as HTMLButtonElement | null;
        overwriteChk?.addEventListener('change', () => {
          if (confirmBtn) confirmBtn.disabled = !overwriteChk.checked;
        });

        document.getElementById('cancelImportDraftBtn')?.addEventListener('click', () => {
          invalidateImportPreview();
          setBanner(null, '');
        });

        document.getElementById('reloadImportDraftBtn')?.addEventListener('click', () => {
          invalidateImportPreview();
          if (currentStaff) void loadServerDraft(currentStaff, true);
        });

        document.getElementById('confirmImportDraftBtn')?.addEventListener('click', () => {
          void runImportRestore();
        });
      };

      const runImportRestore = async () => {
        if (!currentStaff || restoringImport || savingInFlight || reconcilingConflict || pendingReconcile !== null) {
          return;
        }

        // R4-01 (1.3): Recheck preview snapshot against live edit counters, user, site, and revision BEFORE any write!
        const check = diffImportPreviewSnapshot(activeSnapshot, {
          activePreviewSeq: importPreviewSeq,
          userId: currentStaff.id,
          siteKey: SITE_KEY,
          baseRevisionId: currentDraftRevisionId,
          tracker: editTracker,
        });
        if (check.stale) {
          const freshSeq = ++importPreviewSeq;
          activeSnapshot = captureImportPreviewSnapshot({
            previewSeq: freshSeq,
            packageId,
            userId: currentStaff.id,
            siteKey: SITE_KEY,
            baseRevisionId: currentDraftRevisionId,
            tracker: editTracker,
          });
          renderPreviewBanner({ staleReasons: check.reasons });
          showToast('Import paused: editor changed after preview. Review and approve again.');
          return;
        }

        const approvedBaseRevision = activeSnapshot.baseRevisionId;
        const userAtStart = activeSnapshot.userId;
        const btn = document.getElementById('confirmImportDraftBtn') as HTMLButtonElement | null;
        const progressEl = document.getElementById('importProgressNote');
        if (btn) btn.disabled = true;
        restoringImport = true;
        syncActionButtons();

        try {
          // 2F: Upload & finalize every embedded photo (reusing checkpoints on retry).
          const uploadedByKey = new Map<string, { mediaId: string; url: string }>();
          for (let i = 0; i < photoBindings.length; i += 1) {
            const binding = photoBindings[i];
            const checkpointKey = `${packageId}:${binding.key}:${binding.photo.sha256}`;
            const cached = importAssetCheckpoints.get(checkpointKey);
            if (cached) {
              uploadedByKey.set(binding.key, cached);
              continue;
            }
            if (progressEl) {
              progressEl.textContent = `Uploading & finalizing photo ${i + 1} of ${photoBindings.length}…`;
            }
            const ext =
              binding.photo.mimeType === 'image/jpeg'
                ? 'jpg'
                : binding.photo.mimeType === 'image/webp'
                  ? 'webp'
                  : 'png';
            const safeOwner = binding.ownerId.replace(/[^a-zA-Z0-9_-]/g, '_');
            const copy = new Uint8Array(binding.photo.bytes.byteLength);
            copy.set(binding.photo.bytes);
            const photoFile = new File([copy.buffer], `restore-${binding.ownerCollection}-${safeOwner}.${ext}`, {
              type: binding.photo.mimeType,
            });
            const uploaded = await uploadPublicImage(photoFile, binding.ownerCollection, binding.ownerId);
            if (currentStaff?.id !== userAtStart || currentDraftRevisionId !== approvedBaseRevision) {
              throw new Error('Session or draft revision changed during upload. Previous edits preserved.');
            }
            const entry = { mediaId: uploaded.mediaId, url: uploaded.url };
            importAssetCheckpoints.set(checkpointKey, entry);
            uploadedByKey.set(binding.key, entry);
          }

          // R4-01 (1.4): Recheck user and base revision again immediately before draft commit!
          if (currentStaff?.id !== userAtStart || currentDraftRevisionId !== approvedBaseRevision) {
            throw new Error('Session or draft revision changed before import commit. Previous edits preserved.');
          }

          // 2G: Rewrite mediaId + display URLs on a cloned content object before committing.
          const rewrittenContent = rewriteContentWithRestoredMedia(content, photoBindings, uploadedByKey);
          if (progressEl) {
            progressEl.textContent = 'Creating draft revision…';
          }

          const imported = await apiRequest<{ revisionId: string; revisionNumber: number }>(
            '/admin/revisions/import',
            {
              method: 'POST',
              body: {
                baseRevision: approvedBaseRevision,
                content: rewrittenContent,
                changeSummary: `Imported ${format} backup archive (${photoBindings.length} photo${photoBindings.length === 1 ? '' : 's'} restored)`,
              },
            }
          );

          // Clear checkpoints for this package after atomic draft commit succeeds.
          for (const binding of photoBindings) {
            importAssetCheckpoints.delete(`${packageId}:${binding.key}:${binding.photo.sha256}`);
          }
          invalidateImportPreview();

          // 2H: Reload & verify returned draft through GET /admin/site; published site untouched.
          await loadServerDraft(currentStaff, true);
          showToast(
            `Imported as draft rev-${imported.revisionNumber} (${photoBindings.length} photo${photoBindings.length === 1 ? '' : 's'} restored). Published site unchanged.`
          );
        } catch (err) {
          const isConflict = err instanceof ApiError && err.status === 409;
          const msg = err instanceof Error ? err.message : 'Draft import failed. Previous draft unchanged.';
          const checkpointCount = photoBindings.filter((b) =>
            importAssetCheckpoints.has(`${packageId}:${b.key}:${b.photo.sha256}`)
          ).length;
          const retryHint =
            checkpointCount > 0
              ? ` (${checkpointCount}/${photoBindings.length} finalized photo(s) saved for safe retry.)`
              : '';
          renderPreviewBanner({
            errorHtml: `<strong>Import stopped:</strong> ${escapeHtml(msg + retryHint)}`,
            isConflict,
          });
          showToast(msg);
        } finally {
          restoringImport = false;
          syncActionButtons();
        }
      };

      renderPreviewBanner();
    } catch {
      if (thisPreviewSeq === importPreviewSeq) {
        showToast('Could not read the selected archive file.');
      }
    } finally {
      inputEl.value = '';
    }
  });

  // R4-02 (2.1–2.4): Reset working draft to defaults via a recoverable DRAFT server revision.
  // NEVER clears local photos, cloud assets, previous revision, or the active published pointer.
  document.getElementById('resetBtn')?.addEventListener('click', () => {
    if (!currentStaff || restoringImport || savingInFlight || reconcilingConflict || pendingReconcile !== null) {
      return;
    }

    const defaultContent = getDefaultCmsState();
    const countsSummary = (Object.keys(TAB_META) as TabKey[])
      .map((k) => `${k}: ${defaultContent[k].length}`)
      .join(', ');
    const priorActiveRevId = activeRevisionId;
    const thisPreviewSeq = ++importPreviewSeq;
    let resetSnapshot: ImportPreviewSnapshot = captureImportPreviewSnapshot({
      previewSeq: thisPreviewSeq,
      packageId: 'reset-defaults',
      userId: currentStaff.id,
      siteKey: SITE_KEY,
      baseRevisionId: currentDraftRevisionId,
      tracker: editTracker,
    });

    const renderResetBanner = (
      opts: { errorHtml?: string; isConflict?: boolean; staleReasons?: string[] } = {}
    ) => {
      const { errorHtml, isConflict = false, staleReasons = [] } = opts;
      const dirtyNow = editTracker.dirtyTabs();
      const requireOverwriteConfirm = dirtyNow.length > 0 || staleReasons.length > 0;
      const baseLabel = resetSnapshot.baseRevisionId
        ? escapeHtml(resetSnapshot.baseRevisionId)
        : 'initial draft (none)';
      const staleHtml =
        staleReasons.length > 0
          ? `<div style="margin-bottom:6px;"><strong>Reset preview invalidated — editor changed:</strong><ul style="margin:4px 0 0 18px;padding:0;">${staleReasons.map((r) => `<li>${escapeHtml(r)}</li>`).join('')}</ul></div>`
          : '';

      setBanner(
        errorHtml || staleReasons.length > 0 ? 'error' : 'conflict',
        staleHtml +
          (errorHtml ? `${errorHtml}<div style="margin-top:8px;"></div>` : '') +
          `<strong>Reset draft to defaults (base: <code>${baseLabel}</code>):</strong><br/>` +
          `Affected collections (${escapeHtml(countsSummary)}). ` +
          `Creates a new <strong>DRAFT</strong> revision — <strong>Publishing is separate</strong>, and local/cloud photos &amp; prior revisions are preserved.` +
          (requireOverwriteConfirm
            ? `<label style="display:block;margin-top:8px;font-size:12px;"><input type="checkbox" id="confirmResetOverwriteChk" /> I confirm replacing my current editor work (${dirtyNow.length > 0 ? escapeHtml(dirtyNow.join(', ')) : 'latest state'}) with a default draft.</label>`
            : '') +
          `<div style="margin-top:8px;display:flex;flex-wrap:wrap;gap:8px;align-items:center;">` +
          (isConflict
            ? `<button type="button" id="reloadResetDraftBtn" class="btn btn-sm btn-primary">Reload Server Draft &amp; Re-Preview</button>`
            : `<button type="button" id="confirmResetDraftBtn" class="btn btn-sm admin-btn-danger" ${requireOverwriteConfirm ? 'disabled' : ''}>Confirm Reset Draft</button>`) +
          `<button type="button" id="cancelResetDraftBtn" class="btn btn-sm admin-btn-outline">Cancel</button>` +
          `</div>`
      );

      const chk = document.getElementById('confirmResetOverwriteChk') as HTMLInputElement | null;
      const confirmBtn = document.getElementById('confirmResetDraftBtn') as HTMLButtonElement | null;
      chk?.addEventListener('change', () => {
        if (confirmBtn) confirmBtn.disabled = !chk.checked;
      });
      document.getElementById('cancelResetDraftBtn')?.addEventListener('click', () => {
        invalidateImportPreview();
        setBanner(null, '');
      });
      document.getElementById('reloadResetDraftBtn')?.addEventListener('click', () => {
        invalidateImportPreview();
        if (currentStaff) void loadServerDraft(currentStaff, true);
      });
      confirmBtn?.addEventListener('click', () => {
        void executeServerReset();
      });
    };

    const executeServerReset = async () => {
      if (!currentStaff || restoringImport || savingInFlight || reconcilingConflict || pendingReconcile !== null) {
        return;
      }
      const check = diffImportPreviewSnapshot(resetSnapshot, {
        activePreviewSeq: importPreviewSeq,
        userId: currentStaff.id,
        siteKey: SITE_KEY,
        baseRevisionId: currentDraftRevisionId,
        tracker: editTracker,
      });
      if (check.stale) {
        resetSnapshot = captureImportPreviewSnapshot({
          previewSeq: ++importPreviewSeq,
          packageId: 'reset-defaults',
          userId: currentStaff.id,
          siteKey: SITE_KEY,
          baseRevisionId: currentDraftRevisionId,
          tracker: editTracker,
        });
        renderResetBanner({ staleReasons: check.reasons });
        showToast('Reset paused: editor changed after preview. Review and confirm again.');
        return;
      }

      // 2.2: Validate stable unique IDs across all 7 collections before sending.
      for (const col of Object.keys(TAB_META) as TabKey[]) {
        const seen = new Set<string>();
        for (const item of defaultContent[col] as unknown as GenericItem[]) {
          if (!item.id || seen.has(item.id)) {
            renderResetBanner({
              errorHtml: `<strong>Default schema validation failed:</strong> invalid or duplicate ID in ${escapeHtml(col)}.`,
            });
            return;
          }
          seen.add(item.id);
        }
      }

      const confirmBtn = document.getElementById('confirmResetDraftBtn') as HTMLButtonElement | null;
      if (confirmBtn) confirmBtn.disabled = true;
      const userAtStart = currentStaff.id;
      const myResetSeq = ++resetRequestSeq;
      const submittedVersions = new Map<TabKey, number>();
      for (const col of Object.keys(TAB_META) as TabKey[]) {
        submittedVersions.set(col, editTracker.getVersion(col));
      }
      restoringImport = true;
      syncActionButtons();

      let committedRev: { revisionId: string; revisionNumber: number } | null = null;
      try {
        committedRev = await apiRequest<{ revisionId: string; revisionNumber: number }>(
          '/admin/revisions/import',
          {
            method: 'POST',
            body: {
              baseRevision: resetSnapshot.baseRevisionId,
              content: defaultContent,
              changeSummary: 'Reset working draft to defaults',
            },
          }
        );

        // R5-01: Ignore late responses from older reset requests or after account switch.
        if (myResetSeq !== resetRequestSeq || currentStaff?.id !== userAtStart) return;

        // R5-01 (2.3): Reload GET /admin/site and strictly verify revision ID,
        // published pointer (including null!), ordered IDs, editable fields, and media refs.
        const verified = await fetchAdminDraftSite();
        if (myResetSeq !== resetRequestSeq || currentStaff?.id !== userAtStart) return;

        const verification = compareResetDraftVerification({
          expectedRevisionId: committedRev.revisionId,
          actualRevisionId: verified.revisionId,
          expectedActiveRevisionId: priorActiveRevId,
          actualActiveRevisionId: verified.activeRevisionId,
          expectedContent: defaultContent,
          actualContent: verified.content,
        });

        if (!verification.ok || !verified.content) {
          unverifiedReset = true;
          const detailText = verification.reasons.slice(0, 3).map(escapeHtml).join(' ');
          setBanner(
            'error',
            `<strong>Unverified reset:</strong> Draft revision ${escapeHtml(committedRev.revisionId)} was created, ` +
              `but server verification failed (${detailText || 'content mismatch'}). ` +
              `Your local draft is retained and publishing is blocked until reviewed. ` +
              `<button type="button" id="reconcileResetBtn" class="btn btn-sm admin-btn-outline" style="margin-left:8px;">Reload Server Draft</button>`
          );
          document.getElementById('reconcileResetBtn')?.addEventListener('click', () => {
            if (currentStaff) void loadServerDraft(currentStaff, true);
          });
          setStatus('Reset unverified — reload required', true);
          syncActionButtons();
          return;
        }

        // Preserve newer local edits if any tab changed while reset was in flight (R5-01).
        const midFlightEditedTabs = (Object.keys(TAB_META) as TabKey[]).filter(
          (col) => editTracker.getVersion(col) !== (submittedVersions.get(col) ?? 0)
        );
        if (midFlightEditedTabs.length > 0) {
          unverifiedReset = true;
          currentDraftRevisionId = verified.revisionId;
          activeRevisionId = verified.activeRevisionId;
          setBanner(
            'error',
            `<strong>Reset needs review:</strong> Draft rev-${committedRev.revisionNumber} saved on server, ` +
              `but local edits occurred in (${escapeHtml(midFlightEditedTabs.join(', '))}) during the request. ` +
              `Your newer edits are preserved and publishing is blocked until reconciled. ` +
              `<button type="button" id="reconcileResetBtn" class="btn btn-sm admin-btn-outline" style="margin-left:8px;">Reload Server Draft</button>`
          );
          document.getElementById('reconcileResetBtn')?.addEventListener('click', () => {
            if (currentStaff) void loadServerDraft(currentStaff, true);
          });
          setStatus('Reset needs review — unsaved edits kept', true);
          syncActionButtons();
          return;
        }

        // Only clear dirty flags and show success AFTER strict server verification passes (R5-01)!
        invalidateImportPreview();
        unverifiedReset = false;
        activeRevisionId = verified.activeRevisionId;
        currentDraftRevisionId = verified.revisionId;
        state = verified.content;
        editTracker.resetAll();
        dirty = false;
        captureBaselinesFromState(state, currentDraftRevisionId);
        renderEditor();
        updateCounts();
        setBanner(null, '');
        setStatus(`Draft reset · rev-${committedRev.revisionNumber}`, false);
        showToast(`Reset saved as draft rev-${committedRev.revisionNumber}. Published site unchanged.`);
        syncActionButtons();
      } catch (err) {
        if (myResetSeq !== resetRequestSeq || currentStaff?.id !== userAtStart) return;
        if (committedRev) {
          unverifiedReset = true;
          setBanner(
            'error',
            `<strong>Unverified reset:</strong> Revision ${escapeHtml(committedRev.revisionId)} was committed, ` +
              `but reloading from the server failed. Publishing is blocked until reloaded. ` +
              `<button type="button" id="reconcileResetBtn" class="btn btn-sm admin-btn-outline" style="margin-left:8px;">Reload Server Draft</button>`
          );
          document.getElementById('reconcileResetBtn')?.addEventListener('click', () => {
            if (currentStaff) void loadServerDraft(currentStaff, true);
          });
          setStatus('Reset unverified — reload required', true);
          syncActionButtons();
          return;
        }
        const isConflict = err instanceof ApiError && err.status === 409;
        const isTimeout = err instanceof ApiError && err.status === 0;
        const msg =
          isTimeout
            ? 'Reset request timed out. Check revision history / reload before retrying — local photos and edits are preserved.'
            : err instanceof ApiError
              ? err.message
              : 'Unable to reset draft. Previous state and local photos are preserved.';
        renderResetBanner({
          errorHtml: `<strong>Reset stopped:</strong> ${escapeHtml(msg)}`,
          isConflict: isConflict || isTimeout,
        });
        showToast(msg);
      } finally {
        restoringImport = false;
        syncActionButtons();
      }
    };

    renderResetBanner();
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
