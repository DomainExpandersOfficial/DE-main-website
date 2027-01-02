import { mountShell, type PageKey } from './layout';
import { fetchPublicSiteWithFallback, loadInitialPublicSite, type CmsState } from './data/cmsStore';
import { getTeamPhoto, loadTeamPhotoWithFallback, projectPhotoKey } from './data/imageStore';
import { CONTACT, LEGAL_DOCS } from './data/siteData';
import type { LegalDoc } from './types';
import { computeRatingSummary, findAdvisorReply } from './utils/advisor';
import { initEnquiryModal } from './utils/enquiryForm';
import { resolveMediaDisplayUrl } from './utils/media';
import { initOutboundTracking } from './utils/outbound';
import { escapeHtml, waUrl, wireKeyboardTabs } from './utils/ui';

const initialPublic = loadInitialPublicSite();
let currentPublicRevisionId: string | null = initialPublic.revision;
let appliedSequence = 0;

let SERVICES = initialPublic.state.services;
let PROJECTS = initialPublic.state.projects;
let PIPELINE_STAGES = initialPublic.state.pipeline;
let TEAM = initialPublic.state.team;
let TESTIMONIALS = initialPublic.state.testimonials;
let FAQS = initialPublic.state.faqs;
let ADVISOR_KB = initialPublic.state.advisorKb;

let activeProjectIdx = 0;
let activeStageIdx = 0;
let activeReviewIdx = 0;
let lastFocusedEl: HTMLElement | null = null;

// ==========================================================================
// SERVICES (Cisco Underline Tabs + HCLTech Accent Cards)
// ==========================================================================
function getServiceGraphic(id: string): string {
  if (id === 'marketing') {
    // Flowing concentric waves & expanding ripples
    return `
      <svg class="svc-graphic" viewBox="0 0 180 140" fill="none" aria-hidden="true">
        <g class="svc-layer svc-layer-1">
          <path d="M 18 110 C 56 64, 114 68, 168 24" stroke="rgba(42,95,74,0.22)" stroke-width="1.4" stroke-linecap="round"/>
          <path d="M 8 128 C 52 78, 118 82, 176 40" stroke="rgba(184,232,214,0.72)" stroke-width="6" stroke-linecap="round"/>
        </g>
        <g class="svc-layer svc-layer-2">
          <circle cx="132" cy="48" r="52" stroke="rgba(207,233,247,0.75)" stroke-width="1.5"/>
          <circle cx="132" cy="48" r="36" stroke="rgba(184,232,214,0.78)" stroke-width="1.6" fill="rgba(184,232,214,0.14)"/>
        </g>
        <g class="svc-layer svc-layer-3">
          <circle cx="132" cy="48" r="20" fill="rgba(255,255,255,0.6)" stroke="rgba(255,255,255,0.92)" stroke-width="1.4"/>
          <circle cx="132" cy="48" r="7" fill="rgba(42,95,74,0.28)"/>
        </g>
      </svg>`;
  }
  if (id === 'ai') {
    // Soft interconnected nodes with an organic liquid core
    return `
      <svg class="svc-graphic" viewBox="0 0 180 140" fill="none" aria-hidden="true">
        <g class="svc-layer svc-layer-1">
          <line x1="68" y1="36" x2="120" y2="58" stroke="rgba(138,124,184,0.34)" stroke-width="1.2"/>
          <line x1="120" y1="58" x2="156" y2="28" stroke="rgba(42,95,74,0.28)" stroke-width="1.2"/>
          <line x1="120" y1="58" x2="148" y2="104" stroke="rgba(107,142,174,0.32)" stroke-width="1.2"/>
          <line x1="120" y1="58" x2="78" y2="96" stroke="rgba(42,95,74,0.24)" stroke-width="1.2"/>
        </g>
        <g class="svc-layer svc-layer-2">
          <path d="M 96 48 C 102 26, 134 24, 146 44 C 158 64, 144 88, 122 86 C 98 84, 90 70, 96 48 Z"
            fill="rgba(221,214,243,0.42)" stroke="rgba(255,255,255,0.9)" stroke-width="1.4"/>
          <circle cx="122" cy="56" r="14" fill="rgba(184,232,214,0.52)" stroke="rgba(255,255,255,0.92)" stroke-width="1.2"/>
        </g>
        <g class="svc-layer svc-layer-3">
          <circle cx="68" cy="36" r="6" fill="rgba(207,233,247,0.85)" stroke="#FFFFFF" stroke-width="1.4"/>
          <circle cx="156" cy="28" r="5" fill="rgba(184,232,214,0.9)" stroke="#FFFFFF" stroke-width="1.3"/>
          <circle cx="148" cy="104" r="7" fill="rgba(221,214,243,0.88)" stroke="#FFFFFF" stroke-width="1.4"/>
          <circle cx="78" cy="96" r="4.5" fill="rgba(255,255,255,0.9)" stroke="rgba(42,95,74,0.3)" stroke-width="1.2"/>
        </g>
      </svg>`;
  }
  if (id === 'engineering') {
    // Layered translucent geometric ribbons
    return `
      <svg class="svc-graphic" viewBox="0 0 180 140" fill="none" aria-hidden="true">
        <g class="svc-layer svc-layer-1">
          <polygon points="122,18 168,44 122,70 76,44" fill="rgba(207,233,247,0.38)" stroke="rgba(255,255,255,0.85)" stroke-width="1.3"/>
        </g>
        <g class="svc-layer svc-layer-2">
          <polygon points="122,42 168,68 122,94 76,68" fill="rgba(184,232,214,0.42)" stroke="rgba(42,95,74,0.22)" stroke-width="1.2"/>
        </g>
        <g class="svc-layer svc-layer-3">
          <polygon points="122,66 168,92 122,118 76,92" fill="rgba(255,255,255,0.52)" stroke="rgba(255,255,255,0.95)" stroke-width="1.4"/>
          <line x1="122" y1="18" x2="122" y2="118" stroke="rgba(42,95,74,0.2)" stroke-width="1.1" stroke-dasharray="3 4"/>
        </g>
      </svg>`;
  }
  if (id === 'saas') {
    // Interlocking rounded glass surfaces
    return `
      <svg class="svc-graphic" viewBox="0 0 180 140" fill="none" aria-hidden="true">
        <g class="svc-layer svc-layer-1">
          <rect x="64" y="16" width="84" height="58" rx="16" fill="rgba(221,214,243,0.38)" stroke="rgba(255,255,255,0.88)" stroke-width="1.3"/>
        </g>
        <g class="svc-layer svc-layer-2">
          <rect x="92" y="42" width="76" height="60" rx="16" fill="rgba(207,233,247,0.44)" stroke="rgba(255,255,255,0.92)" stroke-width="1.4"/>
        </g>
        <g class="svc-layer svc-layer-3">
          <rect x="74" y="64" width="66" height="50" rx="14" fill="rgba(184,232,214,0.38)" stroke="rgba(255,255,255,0.95)" stroke-width="1.4"/>
          <rect x="88" y="80" width="38" height="4" rx="2" fill="rgba(42,95,74,0.24)"/>
          <rect x="88" y="90" width="24" height="4" rx="2" fill="rgba(42,95,74,0.16)"/>
        </g>
      </svg>`;
  }
  // Minimal liquid glass fallback for any custom service created in Admin CMS
  return `
    <svg class="svc-graphic" viewBox="0 0 180 140" fill="none" aria-hidden="true">
      <g class="svc-layer svc-layer-1">
        <circle cx="128" cy="52" r="44" fill="rgba(184,232,214,0.22)" stroke="rgba(255,255,255,0.8)" stroke-width="1.3"/>
      </g>
      <g class="svc-layer svc-layer-2">
        <circle cx="128" cy="52" r="26" fill="rgba(207,233,247,0.34)" stroke="rgba(255,255,255,0.92)" stroke-width="1.3"/>
      </g>
    </svg>`;
}

function bindServiceCardInteractions(grid: HTMLElement): void {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  if (window.matchMedia('(hover: none), (pointer: coarse)').matches) return;

  grid.querySelectorAll<HTMLElement>('.service-card').forEach((card) => {
    let rafId = 0;
    let targetX = 50;
    let targetY = 50;
    let targetRx = 0;
    let targetRy = 0;
    let targetLx = 0;
    let targetLy = 0;

    const flush = () => {
      rafId = 0;
      card.style.setProperty('--card-x', `${targetX.toFixed(1)}%`);
      card.style.setProperty('--card-y', `${targetY.toFixed(1)}%`);
      card.style.setProperty('--card-rx', `${targetRx.toFixed(2)}deg`);
      card.style.setProperty('--card-ry', `${targetRy.toFixed(2)}deg`);
      card.style.setProperty('--card-lx', `${targetLx.toFixed(1)}px`);
      card.style.setProperty('--card-ly', `${targetLy.toFixed(1)}px`);
    };

    card.addEventListener(
      'pointermove',
      (e) => {
        const rect = card.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const px = (e.clientX - rect.left) / rect.width;
        const py = (e.clientY - rect.top) / rect.height;
        targetX = px * 100;
        targetY = py * 100;
        // Max 2.6° restrained tilt
        targetRx = (0.5 - py) * 5.2;
        targetRy = (px - 0.5) * 5.2;
        // Gentle internal SVG layer shift
        targetLx = (px - 0.5) * 10;
        targetLy = (py - 0.5) * 8;
        if (!rafId) rafId = window.requestAnimationFrame(flush);
      },
      { passive: true }
    );

    card.addEventListener(
      'pointerleave',
      () => {
        targetRx = 0;
        targetRy = 0;
        targetLx = 0;
        targetLy = 0;
        if (!rafId) rafId = window.requestAnimationFrame(flush);
      },
      { passive: true }
    );
  });
}

function renderServices(filter: string = 'all'): void {
  const grid = document.getElementById('servicesGrid');
  if (!grid) return;
  const list = filter === 'all' ? SERVICES : SERVICES.filter((s) => s.id === filter);

  if (list.length === 0) {
    grid.innerHTML = `<div class="empty-state-msg">No services published yet.</div>`;
    return;
  }

  grid.innerHTML = list
    .map(
      (s) => `
      <article class="service-card" data-service-id="${escapeHtml(s.id)}">
        <div class="svc-graphic-wrap" aria-hidden="true">${getServiceGraphic(s.id)}</div>
        <div class="service-top">
          <span class="mono-index">[${escapeHtml(s.number)}]</span>
          <span class="service-badge">${escapeHtml(s.badge)}</span>
        </div>
        <h3>${escapeHtml(s.title)}</h3>
        <p class="service-tagline">// ${escapeHtml(s.tagline)}</p>
        <p class="service-desc">${escapeHtml(s.description)}</p>
        <div class="service-metric-box">
          <span class="mono-label">BENCHMARK</span>
          <strong>${escapeHtml(s.metrics)}</strong>
        </div>
        <ul class="service-caps">
          ${s.capabilities.map((c) => `<li>${escapeHtml(c)}</li>`).join('')}
        </ul>
        <div class="service-foot">
          <span class="telemetry-chip">${escapeHtml(s.telemetry)}</span>
          <button type="button" class="inline-link link-btn" data-service-modal="${escapeHtml(s.id)}">Deploy System →</button>
        </div>
      </article>`
    )
    .join('');

  grid.querySelectorAll<HTMLButtonElement>('[data-service-modal]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.serviceModal;
      if (id) openServiceModal(id);
    });
  });

  bindServiceCardInteractions(grid);
}

let activeServiceFilter = 'all';

function renderServiceTabs(): void {
  const bar = document.querySelector<HTMLElement>('.tabs-bar');
  if (!bar) return;

  if (activeServiceFilter !== 'all' && !SERVICES.some((s) => s.id === activeServiceFilter)) {
    activeServiceFilter = 'all';
  }

  const allCount = String(SERVICES.length).padStart(2, '0');
  const tabsHtml = [
    `<button type="button" class="tab-btn ${activeServiceFilter === 'all' ? 'active' : ''}" role="tab" aria-selected="${activeServiceFilter === 'all'}" tabindex="${activeServiceFilter === 'all' ? '0' : '-1'}" data-service-tab="all">All Disciplines (${allCount})</button>`,
    ...SERVICES.map((s) => {
      const active = activeServiceFilter === s.id;
      return `<button type="button" class="tab-btn ${active ? 'active' : ''}" role="tab" aria-selected="${active}" tabindex="${active ? '0' : '-1'}" data-service-tab="${escapeHtml(s.id)}">${escapeHtml(s.number)} ${escapeHtml(s.title)}</button>`;
    }),
  ].join('');
  bar.innerHTML = tabsHtml;

  const tabs = bar.querySelectorAll<HTMLButtonElement>('[data-service-tab]');
  tabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      activeServiceFilter = tab.dataset.serviceTab ?? 'all';
      tabs.forEach((t) => {
        const isActive = t === tab;
        t.classList.toggle('active', isActive);
        t.setAttribute('aria-selected', String(isActive));
        t.setAttribute('tabindex', isActive ? '0' : '-1');
      });
      renderServices(activeServiceFilter);
    });
  });
}

function initServiceTabs(): void {
  const bar = document.querySelector('.tabs-bar');
  if (!bar) return;
  renderServiceTabs();
  wireKeyboardTabs(bar, '[data-service-tab]', 'horizontal');
}

// ==========================================================================
// PROJECTS HORIZONTAL SIDE-SCROLL TRACK (Snap + Drag + Arrows + Synced Tabs)
// ==========================================================================
async function renderProjectTrack(): Promise<void> {
  const track = document.getElementById('projectSpotlight');
  if (!track) return;

  const controls = document.querySelector<HTMLElement>('.work-controls');
  if (PROJECTS.length === 0) {
    if (controls) controls.hidden = true;
    track.innerHTML = `<div class="empty-state-msg">No projects published yet. Add projects from Admin CMS.</div>`;
    return;
  }
  if (controls) controls.hidden = PROJECTS.length <= 1;
  activeProjectIdx = Math.max(0, Math.min(PROJECTS.length - 1, activeProjectIdx));

  const seqAtStart = appliedSequence;
  const resolvedImages = await Promise.all(
    PROJECTS.map(async (p, i) => {
      if (p.imageUrl) return p.imageUrl;
      if (p.mediaId) {
        const remoteUrl = await resolveMediaDisplayUrl(p.mediaId);
        if (remoteUrl) return remoteUrl;
      }
      const blob = await getTeamPhoto(projectPhotoKey(p.id, i)).catch(() => undefined);
      return blob ? URL.createObjectURL(blob) : undefined;
    })
  );
  // Ignore late image results from an older revision (A1.11).
  if (seqAtStart !== appliedSequence) return;

  track.innerHTML = PROJECTS.map(
    (p, i) => {
      const imgUrl = resolvedImages[i];
      return `
      <article class="project-slide" data-slide-idx="${i}">
        <div class="spotlight-visual ${imgUrl ? 'has-image' : ''}">
          <div class="browser-chrome">
            <span class="dot dot-r"></span>
            <span class="dot dot-y"></span>
            <span class="dot dot-g"></span>
            <span class="browser-url">${escapeHtml(p.url)}</span>
          </div>
          ${imgUrl
            ? `<img class="spotlight-preview-img" src="${escapeHtml(imgUrl)}" alt="${escapeHtml(p.title)} preview" />`
            : `<div class="visual-core">
            <span class="visual-core-cat">${escapeHtml(p.category)}</span>
            <h3>${escapeHtml(p.title)}</h3>
          </div>
          <div class="visual-tags">
            ${p.tags.map((t) => `<span>${escapeHtml(t)}</span>`).join('')}
          </div>
          <div class="stat-circle" aria-label="${escapeHtml(p.metrics)}">
            <span class="stat-circle-val tabular-nums">${escapeHtml(p.statShort)}</span>
            <span class="stat-circle-lbl">${escapeHtml(p.statLabel)}</span>
          </div>`}
        </div>

        <div class="spotlight-copy">
          <div class="spotlight-meta">
            <span class="mono-label text-cyan">PROJECT ARCHITECTURE // ${escapeHtml(p.number)}</span>
            <span class="badge-mint">● PRODUCTION ACTIVE</span>
          </div>
          <h3>${escapeHtml(p.title)}</h3>
          <p class="spotlight-client">CLIENT: ${escapeHtml(p.client)}</p>
          <p class="spotlight-desc">${escapeHtml(p.description)}</p>
          <ul class="spotlight-features">
            ${p.features.map((f) => `<li>${escapeHtml(f)}</li>`).join('')}
          </ul>
          <div class="spotlight-actions">
            ${p.external
        ? `<a class="btn btn-primary btn-sm" href="${escapeHtml(p.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(p.linkText)} ↗</a>`
        : `<button type="button" class="btn btn-primary btn-sm" data-inspect-project="${escapeHtml(p.id)}">${escapeHtml(p.linkText)} →</button>`
      }
            <a class="btn btn-ghost-dark btn-sm" href="${escapeHtml(waUrl(`Hello Domain Expanders, I would like to request an architecture similar to ${p.title}.`))}" target="_blank" rel="noopener noreferrer">
              Request Similar System
            </a>
          </div>
        </div>
      </article>`;
    }
  ).join('');

  track.querySelectorAll<HTMLButtonElement>('[data-inspect-project]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.inspectProject;
      if (id) openProjectModal(id);
    });
  });
}

function scrollToProject(idx: number): void {
  const track = document.getElementById('projectSpotlight');
  if (!track) return;
  const clamped = Math.max(0, Math.min(PROJECTS.length - 1, idx));
  activeProjectIdx = clamped;
  const slide = track.querySelector<HTMLElement>(`[data-slide-idx="${clamped}"]`);
  if (slide) {
    track.scrollTo({ left: slide.offsetLeft, behavior: 'smooth' });
  }
  syncProjectTiles();
}

function syncProjectTiles(): void {
  document.querySelectorAll<HTMLButtonElement>('[data-project-idx]').forEach((tile) => {
    const isActive = Number(tile.dataset.projectIdx) === activeProjectIdx;
    tile.classList.toggle('active', isActive);
    tile.setAttribute('aria-pressed', String(isActive));
  });
}

function initProjectCarousel(): void {
  const track = document.getElementById('projectSpotlight');
  if (!track || PROJECTS.length === 0) return;

  document.getElementById('prevProject')?.addEventListener('click', () => {
    if (PROJECTS.length === 0) return;
    scrollToProject((activeProjectIdx - 1 + PROJECTS.length) % PROJECTS.length);
  });
  document.getElementById('nextProject')?.addEventListener('click', () => {
    if (PROJECTS.length === 0) return;
    scrollToProject((activeProjectIdx + 1) % PROJECTS.length);
  });

  // Sync active tab as user side-scrolls
  let scrollRaf = 0;
  track.addEventListener(
    'scroll',
    () => {
      window.cancelAnimationFrame(scrollRaf);
      scrollRaf = window.requestAnimationFrame(() => {
        const w = track.clientWidth || 1;
        const idx = Math.round(track.scrollLeft / w);
        if (idx !== activeProjectIdx && idx >= 0 && idx < PROJECTS.length) {
          activeProjectIdx = idx;
          syncProjectTiles();
        }
      });
    },
    { passive: true }
  );

  // Mouse click-and-drag side scroll
  let isDown = false;
  let startX = 0;
  let startScroll = 0;
  track.addEventListener('mousedown', (e) => {
    if ((e.target as HTMLElement).closest('a, button')) return;
    isDown = true;
    startX = e.pageX;
    startScroll = track.scrollLeft;
    track.classList.add('dragging');
  });
  window.addEventListener('mouseup', () => {
    if (!isDown) return;
    isDown = false;
    track.classList.remove('dragging');
  });
  window.addEventListener('mousemove', (e) => {
    if (!isDown) return;
    e.preventDefault();
    track.scrollLeft = startScroll - (e.pageX - startX);
  });

  // Keyboard arrows when carousel is focused
  track.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      scrollToProject(activeProjectIdx + 1);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      scrollToProject(activeProjectIdx - 1);
    }
  });
}

function renderProjectsGrid(): void {
  const grid = document.getElementById('projectsGrid');
  if (!grid) return;

  if (PROJECTS.length === 0) {
    grid.innerHTML = '';
    return;
  }

  activeProjectIdx = Math.max(0, Math.min(PROJECTS.length - 1, activeProjectIdx));
  grid.innerHTML = PROJECTS.map(
    (p, i) => `
      <button type="button" class="project-tile ${i === activeProjectIdx ? 'active' : ''}" data-project-idx="${i}" aria-pressed="${i === activeProjectIdx}">
        <span class="project-tile-num">${escapeHtml(p.number)} // ${escapeHtml(p.tags[0] ?? p.category)}</span>
        <h4>${escapeHtml(p.title)}</h4>
        <p>${escapeHtml(p.metrics)}</p>
      </button>`
  ).join('');

  grid.querySelectorAll<HTMLButtonElement>('[data-project-idx]').forEach((tile) => {
    tile.addEventListener('click', () => {
      scrollToProject(Number(tile.dataset.projectIdx));
    });
  });
}

// ==========================================================================
// PIPELINE (#process — Keyboard Accessible Vertical Tabs)
// ==========================================================================
function renderPipelineFlow(count: number, activeIdx: number): void {
  const flow = document.getElementById('pipelineFlow');
  if (!flow) return;
  if (count <= 0) {
    flow.innerHTML = '';
    return;
  }

  const startX = 60;
  const endX = 840;
  const span = count > 1 ? (endX - startX) / (count - 1) : 0;
  const pts = Array.from({ length: count }, (_, i) => ({
    x: count > 1 ? startX + i * span : 450,
    y: i % 2 === 0 ? 44 : 26,
  }));

  // Build thin organic wavy curve connecting every stage
  let d = `M ${pts[0].x} ${pts[0].y}`;
  for (let i = 1; i < pts.length; i += 1) {
    const prev = pts[i - 1];
    const curr = pts[i];
    const cx = (prev.x + curr.x) / 2;
    d += ` C ${cx} ${prev.y}, ${cx} ${curr.y}, ${curr.x} ${curr.y}`;
  }

  const progressPct = count > 1 ? (activeIdx / (count - 1)) * 100 : 100;
  const dashOffset = Math.max(0, 100 - progressPct);

  let activePath = flow.querySelector<SVGPathElement>('.pf-active-path');
  const existingNodes = flow.querySelectorAll<HTMLElement>('.pf-node');

  if (!activePath || existingNodes.length !== count) {
    const nodesHtml = PIPELINE_STAGES.map(
      (st, i) => `
      <button type="button" class="pf-node ${i === activeIdx ? 'is-active' : i < activeIdx ? 'is-complete' : ''}" data-flow-idx="${i}" tabindex="-1" aria-label="${escapeHtml(st.phase)}">
        <span class="pf-node-ring" aria-hidden="true"></span>
        <span class="pf-node-dot" aria-hidden="true"></span>
        <span class="pf-node-label">${escapeHtml(st.number)} · ${escapeHtml(st.phase)}</span>
      </button>`
    ).join('');

    flow.innerHTML = `
      <div class="pf-track-svg-wrap">
        <svg class="pf-svg" viewBox="0 0 900 72" preserveAspectRatio="none" fill="none">
          <defs>
            <linearGradient id="pfLineGrad" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stop-color="#2A5F4A" stop-opacity="0.72" />
              <stop offset="52%" stop-color="#8A7CB8" stop-opacity="0.65" />
              <stop offset="100%" stop-color="#58A891" stop-opacity="0.82" />
            </linearGradient>
          </defs>
          <path class="pf-base-path" d="${d}" stroke="rgba(42, 95, 74, 0.16)" stroke-width="1.6" stroke-linecap="round" />
          <path class="pf-active-path" d="${d}" stroke="url(#pfLineGrad)" stroke-width="2.4" stroke-linecap="round" pathLength="100" stroke-dasharray="100" stroke-dashoffset="${dashOffset.toFixed(2)}" />
        </svg>
      </div>
      <div class="pf-nodes">${nodesHtml}</div>
    `;

    flow.querySelectorAll<HTMLButtonElement>('[data-flow-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeStageIdx = Number(btn.dataset.flowIdx);
        renderPipeline();
      });
    });
    activePath = flow.querySelector<SVGPathElement>('.pf-active-path');
  } else {
    activePath.setAttribute('stroke-dashoffset', dashOffset.toFixed(2));
    existingNodes.forEach((node, i) => {
      const wasActive = node.classList.contains('is-active');
      node.classList.toggle('is-active', i === activeIdx);
      node.classList.toggle('is-complete', i < activeIdx);
      if (i === activeIdx && !wasActive) {
        // Trigger a single restrained pulse only when a stage becomes active
        node.classList.remove('is-pulsing');
        void node.offsetWidth;
        node.classList.add('is-pulsing');
      } else if (i !== activeIdx) {
        node.classList.remove('is-pulsing');
      }
    });
  }
}

function renderPipeline(): void {
  const nav = document.getElementById('pipelineNav');
  const detail = document.getElementById('pipelineDetail');
  if (!nav || !detail) return;

  if (PIPELINE_STAGES.length === 0) {
    nav.innerHTML = '';
    renderPipelineFlow(0, 0);
    detail.innerHTML = `<div class="empty-state-msg">No process stages configured yet. Add stages from Admin CMS.</div>`;
    return;
  }

  activeStageIdx = Math.max(0, Math.min(PIPELINE_STAGES.length - 1, activeStageIdx));
  renderPipelineFlow(PIPELINE_STAGES.length, activeStageIdx);

  // Build buttons once; on subsequent selections update state in place so keyboard focus stays intact
  const existingBtns = nav.querySelectorAll<HTMLButtonElement>('[data-stage-idx]');
  if (existingBtns.length !== PIPELINE_STAGES.length) {
    nav.innerHTML = PIPELINE_STAGES.map(
      (st, i) => `
      <button type="button" role="tab" aria-selected="${i === activeStageIdx}" tabindex="${i === activeStageIdx ? '0' : '-1'}" class="stage-btn ${i === activeStageIdx ? 'active' : ''}" data-stage-idx="${i}">
        <span class="stage-num">${escapeHtml(st.number)}</span>
        <span>
          <strong>${escapeHtml(st.phase)}</strong>
          <small>${escapeHtml(st.cmsTitle)}</small>
        </span>
      </button>`
    ).join('');

    nav.querySelectorAll<HTMLButtonElement>('[data-stage-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeStageIdx = Number(btn.dataset.stageIdx);
        renderPipeline();
      });
    });
  } else {
    existingBtns.forEach((btn, i) => {
      const isActive = i === activeStageIdx;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', String(isActive));
      btn.setAttribute('tabindex', isActive ? '0' : '-1');
    });
  }

  const s = PIPELINE_STAGES[activeStageIdx];
  detail.classList.remove('is-stage-entering');
  detail.innerHTML = `
    <div>
      <div class="pipeline-meta">
        <span class="mono-label text-cyan">[${escapeHtml(s.code)}] // ${escapeHtml(s.systemTag)}</span>
        <span class="mono-label text-mint">${escapeHtml(s.coord)}</span>
      </div>
      <h3>${escapeHtml(s.title)}</h3>
      <p>${escapeHtml(s.description)}</p>
      <div class="pipeline-cms-note">
        <strong>${escapeHtml(s.cmsTitle)}:</strong> ${escapeHtml(s.cmsDesc)}
      </div>
    </div>
    <div class="pipeline-caps">
      ${s.capabilities
      .map(
        (cap, i) => `
        <div class="pipeline-cap">
          <span>[${escapeHtml(s.number)}.${i + 1}]</span>
          ${escapeHtml(cap)}
        </div>`
      )
      .join('')}
    </div>
  `;
  void detail.offsetWidth;
  detail.classList.add('is-stage-entering');
}

// ==========================================================================
// TEAM (#about)
// ==========================================================================
async function renderTeam(): Promise<void> {
  const grid = document.getElementById('teamGrid');
  if (!grid) return;

  const seqAtStart = appliedSequence;
  const resolvedPhotos = await Promise.all(
    TEAM.map(async (m, i) => {
      if (m.photoUrl) return m.photoUrl;
      if (m.mediaId) {
        const remoteUrl = await resolveMediaDisplayUrl(m.mediaId);
        if (remoteUrl) return remoteUrl;
      }
      const blob = await loadTeamPhotoWithFallback(m, i).catch(() => undefined);
      return blob ? URL.createObjectURL(blob) : undefined;
    })
  );
  // Ignore late image results from an older revision (A1.11).
  if (seqAtStart !== appliedSequence) return;

  grid.innerHTML = TEAM.map(
    (m, i) => {
      const photo = resolvedPhotos[i];
      return `
      <article class="team-card" tabindex="0">
        <div class="team-avatar ${photo ? 'has-photo' : ''}">
          ${photo
          ? `<img src="${escapeHtml(photo)}" alt="${escapeHtml(m.name)}" class="team-avatar-img" loading="lazy" />`
          : `<span>${escapeHtml(m.initials)}</span>`
        }
        </div>
        <div class="team-overlay">
          <h3>${escapeHtml(m.name)}</h3>
          <p class="team-role">${escapeHtml(m.role)}</p>
          <div class="team-contacts">
            <a class="contact-link-btn" href="mailto:${escapeHtml(m.email)}">
              <span>${escapeHtml(m.email)}</span>
              <span class="copy-tag" aria-hidden="true">↗</span>
            </a>
          </div>
        </div>
      </article>`;
    }
  ).join('');
}

// ==========================================================================
// TESTIMONIALS (#testimonials — Swipe + Keyboard)
// ==========================================================================
function renderReview(): void {
  const stage = document.getElementById('reviewStage');
  const counter = document.getElementById('reviewCounter');
  const summary = document.getElementById('reviewSummary');
  const controls = document.querySelector<HTMLElement>('.review-controls');
  if (!stage || !counter) return;

  if (TESTIMONIALS.length === 0) {
    stage.innerHTML = `<div class="empty-state-msg">No client reviews published yet.</div>`;
    counter.textContent = '00 / 00';
    if (summary) summary.textContent = 'No client ratings published yet.';
    if (controls) controls.hidden = true;
    return;
  }

  const summaryData = computeRatingSummary(TESTIMONIALS);
  const clampedRatings = summaryData.ratings;
  const avg = summaryData.average;
  if (summary) {
    summary.textContent = `${avg.toFixed(1)} / 5.0 average rating across ${summaryData.count} client ${summaryData.count === 1 ? 'review' : 'reviews'}.`;
  }

  if (controls) controls.hidden = TESTIMONIALS.length <= 1;
  activeReviewIdx = Math.max(0, Math.min(TESTIMONIALS.length - 1, activeReviewIdx));

  const r = TESTIMONIALS[activeReviewIdx];
  const ratingVal = clampedRatings[activeReviewIdx];
  const stars = `${'★'.repeat(ratingVal)}${'☆'.repeat(5 - ratingVal)}`;
  stage.innerHTML = `
    <div class="review-stars" aria-label="${ratingVal} out of 5 stars">${stars}</div>
    <span class="review-badge">${ratingVal.toFixed(1)} / 5.0 PARTNER RATING</span>
    <p class="review-quote">${escapeHtml(r.note)}</p>
    <div class="review-author">
      <div class="review-initials" aria-hidden="true">${escapeHtml(r.initials)}</div>
      <div>
        <strong>${escapeHtml(r.author)}</strong>
        <span>${escapeHtml(r.company)}</span>
      </div>
    </div>
  `;
  counter.textContent = `${String(activeReviewIdx + 1).padStart(2, '0')} / ${String(TESTIMONIALS.length).padStart(2, '0')}`;
}

function initReviewInteractions(): void {
  const next = () => {
    if (TESTIMONIALS.length === 0) return;
    activeReviewIdx = (activeReviewIdx + 1) % TESTIMONIALS.length;
    renderReview();
  };
  const prev = () => {
    if (TESTIMONIALS.length === 0) return;
    activeReviewIdx = (activeReviewIdx - 1 + TESTIMONIALS.length) % TESTIMONIALS.length;
    renderReview();
  };

  document.getElementById('prevReview')?.addEventListener('click', prev);
  document.getElementById('nextReview')?.addEventListener('click', next);

  const stage = document.getElementById('reviewStage');
  let touchStartX: number | null = null;
  stage?.addEventListener(
    'touchstart',
    (e) => {
      touchStartX = e.changedTouches[0]?.clientX ?? null;
    },
    { passive: true }
  );
  stage?.addEventListener(
    'touchend',
    (e) => {
      if (touchStartX === null) return;
      const endX = e.changedTouches[0]?.clientX ?? touchStartX;
      const delta = touchStartX - endX;
      if (delta > 45) next();
      else if (delta < -45) prev();
      touchStartX = null;
    },
    { passive: true }
  );
}

// ==========================================================================
// FAQ ACCORDION (#faq)
// ==========================================================================
function renderFaqs(): void {
  const list = document.getElementById('faqList');
  if (!list) return;

  list.innerHTML = FAQS.map(
    (f, i) => `
      <div class="faq-item ${i === 0 ? 'open' : ''}">
        <button type="button" class="faq-trigger" aria-expanded="${i === 0}" aria-controls="faq-panel-${i}">
          <span class="faq-trigger-left">
            <span class="mono-index">0${i + 1}</span>
            <strong>${escapeHtml(f.question)}</strong>
          </span>
          <span class="faq-plus" aria-hidden="true">+</span>
        </button>
        <div class="faq-panel" id="faq-panel-${i}" role="region">
          <div class="faq-panel-inner">
            <div class="faq-panel-content">
              <p>${escapeHtml(f.answer)}</p>
              <div class="faq-meta">
                <span class="faq-tag">${escapeHtml(f.category)}</span>
                <span class="faq-tag faq-tag-highlight">${escapeHtml(f.highlight)}</span>
              </div>
            </div>
          </div>
        </div>
      </div>`
  ).join('');

  list.querySelectorAll<HTMLButtonElement>('.faq-trigger').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = btn.closest('.faq-item');
      if (!item) return;
      const willOpen = !item.classList.contains('open');
      list.querySelectorAll('.faq-item').forEach((el) => {
        el.classList.remove('open');
        el.querySelector('.faq-trigger')?.setAttribute('aria-expanded', 'false');
      });
      if (willOpen) {
        item.classList.add('open');
        btn.setAttribute('aria-expanded', 'true');
      }
    });
  });
}

// ==========================================================================
// AI PROJECT ADVISOR (#advisor)
// ==========================================================================
function initAdvisor(): void {
  const form = document.getElementById('advisorForm');
  const input = document.getElementById('advisorInput') as HTMLInputElement | null;
  const output = document.getElementById('advisorOutput');
  const answer = document.getElementById('advisorAnswer');
  const tag = document.getElementById('advisorTag');
  const cta = document.getElementById('advisorCta') as HTMLAnchorElement | null;

  if (!form || !input || !output || !answer || !tag || !cta) return;

  const respond = (query: string) => {
    const q = query.trim();
    if (!q) return;

    const match = findAdvisorReply(q, ADVISOR_KB);

    tag.textContent = match.tag;
    answer.textContent = match.answer;
    cta.textContent = match.ctaText;
    cta.href = match.ctaHref;
    if (match.ctaHref.startsWith('http')) {
      cta.target = '_blank';
      cta.rel = 'noopener noreferrer';
    } else {
      cta.removeAttribute('target');
      cta.removeAttribute('rel');
    }
    output.hidden = false;
  };

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    respond(input.value);
  });

  document.querySelectorAll<HTMLButtonElement>('[data-prompt]').forEach((chip) => {
    chip.addEventListener('click', () => {
      const prompt = chip.dataset.prompt ?? '';
      input.value = prompt;
      respond(prompt);
    });
  });
}

// ==========================================================================
// ACCESSIBLE MODALS (Focus Restore + Legal Docs + Services + Projects)
// ==========================================================================
function openModal(eyebrow: string, html: string): void {
  const modal = document.getElementById('detailModal');
  const ey = document.getElementById('modalEyebrow');
  const body = document.getElementById('modalBody');
  const closeBtn = document.getElementById('modalClose');
  if (!modal || !ey || !body) return;

  lastFocusedEl = document.activeElement as HTMLElement | null;
  ey.textContent = eyebrow;
  body.innerHTML = html;
  modal.hidden = false;
  document.body.style.overflow = 'hidden';
  closeBtn?.focus();
}

function closeModal(): void {
  const modal = document.getElementById('detailModal');
  if (!modal || modal.hidden) return;
  modal.hidden = true;
  document.body.style.overflow = '';
  lastFocusedEl?.focus();
  lastFocusedEl = null;
}

function openServiceModal(id: string): void {
  const s = SERVICES.find((x) => x.id === id);
  if (!s) return;
  openModal(
    `DISCIPLINE SPEC // ${s.number}`,
    `
      <h3 id="modalTitle">${escapeHtml(s.title)}</h3>
      <p class="text-cyan">${escapeHtml(s.tagline)}</p>
      <p>${escapeHtml(s.description)}</p>
      <div class="modal-grid">
        <div class="modal-box"><span class="mono-label">BENCHMARK MULTIPLIER</span><strong>${escapeHtml(s.metrics)}</strong></div>
        <div class="modal-box"><span class="mono-label">TELEMETRY</span><strong>${escapeHtml(s.badge)}</strong></div>
      </div>
      <span class="mono-label">CAPABILITY MATRIX:</span>
      <ul class="modal-list">${s.capabilities.map((c) => `<li>${escapeHtml(c)}</li>`).join('')}</ul>
      <a class="btn btn-primary" href="${escapeHtml(waUrl(`Hello Domain Expanders, I would like to commission ${s.title}.`))}" target="_blank" rel="noopener noreferrer">
        Commission This Service ↗
      </a>
    `
  );
}

function openProjectModal(id: string): void {
  const p = PROJECTS.find((x) => x.id === id);
  if (!p) return;
  openModal(
    `PROJECT ARCHITECTURE // ${p.number}`,
    `
      <h3 id="modalTitle">${escapeHtml(p.title)}</h3>
      <p class="text-cyan">${escapeHtml(p.category)}</p>
      <p>${escapeHtml(p.description)}</p>
      <div class="modal-grid">
        <div class="modal-box"><span class="mono-label">PRODUCTION RESULTS</span><strong>${escapeHtml(p.metrics)}</strong></div>
        <div class="modal-box"><span class="mono-label">CLIENT / INDUSTRY</span><strong>${escapeHtml(p.client)}</strong></div>
      </div>
      <span class="mono-label">ARCHITECTURAL MODULES:</span>
      <ul class="modal-list">${p.features.map((f) => `<li>${escapeHtml(f)}</li>`).join('')}</ul>
      <a class="btn btn-primary" href="${escapeHtml(waUrl(`Hello Domain Expanders, I would like to request an architecture similar to ${p.title}.`))}" target="_blank" rel="noopener noreferrer">
        Request Similar System ↗
      </a>
    `
  );
}

function openLegalModal(id: LegalDoc['id']): void {
  const doc = LEGAL_DOCS[id];
  if (!doc) return;
  openModal(
    doc.eyebrow,
    `
      <h3 id="modalTitle">${escapeHtml(doc.title)}</h3>
      <p>${escapeHtml(doc.summary)}</p>
      <ul class="modal-list modal-list-single">
        ${doc.points.map((pt) => `<li>${escapeHtml(pt)}</li>`).join('')}
      </ul>
      <a class="btn btn-primary btn-sm" href="mailto:${CONTACT.email}">
        Contact ${CONTACT.email} ↗
      </a>
    `
  );
}

// ==========================================================================
// SCROLL PROGRESS, SCROLL-SPY & CHROME
// ==========================================================================
function initScrollSpy(): void {
  const navLinks = Array.from(document.querySelectorAll<HTMLAnchorElement>('.primary-nav a[href^="#"]'));
  const drawerItems = Array.from(document.querySelectorAll<HTMLAnchorElement>('.drawer-item[data-section]'));
  const sectionIds = ['hero', 'story', 'metrics', 'services', 'work', 'advisor', 'process', 'about', 'testimonials', 'faq', 'contact'];
  const sections = sectionIds.map((id) => document.getElementById(id)).filter((el): el is HTMLElement => el !== null);

  const observer = new IntersectionObserver(
    (entries) => {
      const visible = entries
        .filter((e) => e.isIntersecting)
        .sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
      if (!visible) return;
      const activeId = visible.target.id;

      navLinks.forEach((link) => {
        link.classList.toggle('active', link.getAttribute('href') === `#${activeId}`);
      });
      drawerItems.forEach((item) => {
        item.classList.toggle('active', item.dataset.section === activeId);
      });
    },
    { rootMargin: '-20% 0px -55% 0px', threshold: [0.1, 0.3, 0.6] }
  );

  sections.forEach((sec) => observer.observe(sec));
}

function initChrome(): void {
  const header = document.getElementById('siteHeader');
  const progressBar = document.getElementById('scrollProgress');

  const onScroll = () => {
    const y = window.scrollY;
    header?.classList.toggle('scrolled', y > 20);
    if (progressBar) {
      const docHeight = document.documentElement.scrollHeight - window.innerHeight;
      const pct = docHeight > 0 ? Math.min(100, (y / docHeight) * 100) : 0;
      progressBar.style.transform = `scaleX(${pct / 100})`;
    }
  };
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  const toggle = document.getElementById('menuToggle');
  const drawer = document.getElementById('mobileDrawer');
  const backdrop = document.getElementById('drawerBackdrop');
  const closeBtn = document.getElementById('drawerClose');

  let drawerCloseTimer: number | undefined;
  const setDrawer = (open: boolean) => {
    if (!drawer || !backdrop || !toggle) return;
    if (drawerCloseTimer !== undefined) {
      window.clearTimeout(drawerCloseTimer);
      drawerCloseTimer = undefined;
    }
    toggle.setAttribute('aria-expanded', String(open));
    document.body.style.overflow = open ? 'hidden' : '';
    if (open) {
      drawer.hidden = false;
      backdrop.hidden = false;
      // Force layout so the slide-in transition runs from translateX(100%)
      void drawer.offsetWidth;
      drawer.classList.add('is-open');
      backdrop.classList.add('is-open');
      closeBtn?.focus({ preventScroll: true });
    } else {
      drawer.classList.remove('is-open');
      backdrop.classList.remove('is-open');
      toggle.focus();
      const delay = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 320;
      drawerCloseTimer = window.setTimeout(() => {
        drawer.hidden = true;
        backdrop.hidden = true;
        drawerCloseTimer = undefined;
      }, delay);
    }
  };

  toggle?.addEventListener('click', () => setDrawer(true));
  closeBtn?.addEventListener('click', () => setDrawer(false));
  backdrop?.addEventListener('click', () => setDrawer(false));
  drawer?.querySelectorAll('a[href^="#"]').forEach((a) =>
    a.addEventListener('click', () => setDrawer(false))
  );

  document.getElementById('modalClose')?.addEventListener('click', closeModal);
  document.getElementById('detailModal')?.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).id === 'detailModal') closeModal();
  });

  document.querySelectorAll<HTMLButtonElement>('[data-legal]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.legal as LegalDoc['id'] | undefined;
      if (id) openLegalModal(id);
    });
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeModal();
      if (drawer?.classList.contains('is-open')) setDrawer(false);
    }
  });
}

function initCounters(): void {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const nums = document.querySelectorAll<HTMLElement>('.metric-value[data-target]');
  const obs = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        const el = entry.target as HTMLElement;
        const target = Number(el.dataset.target);
        const decimals = Number(el.dataset.decimals ?? 0);
        const suffix = el.dataset.suffix ?? '';
        const grouping = el.dataset.grouping === 'true';
        const start = performance.now();
        const duration = 1100;

        const step = (now: number) => {
          const p = Math.min(1, (now - start) / duration);
          const eased = 1 - Math.pow(1 - p, 3);
          const val = target * eased;
          const formatted =
            decimals > 0
              ? val.toFixed(decimals)
              : grouping
                ? Math.round(val).toLocaleString()
                : String(Math.round(val));
          el.textContent = `${formatted}${suffix}`;
          if (p < 1) requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
        obs.unobserve(el);
      });
    },
    { threshold: 0.35 }
  );
  nums.forEach((el) => obs.observe(el));
}

function initHeroLenisIntro(): void {
  const h1 = document.querySelector<HTMLElement>('.hero-copy h1');
  if (!h1) return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  const fullText = h1.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  h1.setAttribute('aria-label', fullText);
  h1.classList.remove('hero-anim');
  h1.classList.add('lenis-hero-title');

  let charIndex = 0;

  const wrapNodes = (node: Node): Node => {
    if (node.nodeType === Node.TEXT_NODE) {
      const frag = document.createDocumentFragment();
      const text = node.textContent ?? '';
      // Group characters per word so narrow viewports never break mid-word
      let wordSpan: HTMLSpanElement | null = null;
      for (const ch of text) {
        if (ch === ' ') {
          wordSpan = null;
          frag.appendChild(document.createTextNode(' '));
        } else {
          if (!wordSpan) {
            wordSpan = document.createElement('span');
            wordSpan.className = 'lenis-word';
            frag.appendChild(wordSpan);
          }
          const span = document.createElement('span');
          span.className = 'lenis-char';
          span.setAttribute('aria-hidden', 'true');
          span.style.setProperty('--i', String(charIndex));
          span.textContent = ch;
          wordSpan.appendChild(span);
          charIndex += 1;
        }
      }
      return frag;
    }

    if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as HTMLElement;
      if (el.tagName === 'BR') return el.cloneNode(true);
      const clone = document.createElement(el.tagName.toLowerCase());
      Array.from(el.attributes).forEach((attr) => clone.setAttribute(attr.name, attr.value));
      Array.from(el.childNodes).forEach((child) => clone.appendChild(wrapNodes(child)));
      return clone;
    }

    return node.cloneNode(true);
  };

  // Split into masked lines around <br>
  const lineChunks: Node[][] = [[]];
  Array.from(h1.childNodes).forEach((node) => {
    if (node.nodeType === Node.ELEMENT_NODE && (node as HTMLElement).tagName === 'BR') {
      lineChunks.push([]);
    } else {
      lineChunks[lineChunks.length - 1].push(node);
    }
  });

  h1.innerHTML = '';
  lineChunks.forEach((chunk) => {
    const lineMask = document.createElement('span');
    lineMask.className = 'lenis-line';
    chunk.forEach((node) => lineMask.appendChild(wrapNodes(node)));
    h1.appendChild(lineMask);
  });

  window.requestAnimationFrame(() => {
    h1.classList.add('is-revealed');
  });
}

function getTodayDateKey(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const INTRO_SEEN_KEY = 'de_intro_seen_date';

function initIntroScreen(onComplete: () => void): void {
  const screen = document.getElementById('introScreen');
  const skipBtn = document.getElementById('introSkip');

  if (!screen) {
    onComplete();
    return;
  }

  // Skip immediately for reduced-motion preferences without blocking interaction
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    screen.remove();
    onComplete();
    return;
  }

  const today = getTodayDateKey();
  try {
    if (localStorage.getItem(INTRO_SEEN_KEY) === today) {
      screen.remove();
      onComplete();
      return;
    }
    localStorage.setItem(INTRO_SEEN_KEY, today);
  } catch {
    // Proceed if storage is blocked
  }

  let finished = false;
  let exitTimer: number | undefined;

  const finish = () => {
    if (finished) return;
    finished = true;
    if (exitTimer !== undefined) window.clearTimeout(exitTimer);
    document.body.classList.remove('intro-active');
    screen.classList.add('is-leaving');
    window.removeEventListener('keydown', onKey);
    onComplete();
    window.setTimeout(() => {
      screen.remove();
    }, 450);
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      finish();
    }
  };

  document.body.classList.add('intro-active');
  skipBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    finish();
  });
  screen.addEventListener('click', finish);
  window.addEventListener('keydown', onKey);

  // Total signature sequence ~1.48s before smooth 0.42s transition (~1.9s total)
  exitTimer = window.setTimeout(finish, 1480);
}

function initHeroSculptureParallax(): void {
  const hero = document.getElementById('hero');
  const sculpture = document.getElementById('heroSculpture');
  if (!hero || !sculpture) return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  if (window.matchMedia('(max-width: 979px)').matches) return;
  if (!window.matchMedia('(pointer: fine)').matches) return;

  const MAX_OFFSET = 8; // Subtle 6–10px optical glass shift
  let targetX = 0;
  let targetY = 0;
  let currentX = 0;
  let currentY = 0;
  let rafId = 0;

  const animate = () => {
    currentX += (targetX - currentX) * 0.08;
    currentY += (targetY - currentY) * 0.08;
    sculpture.style.setProperty('--hero-px', `${currentX.toFixed(2)}px`);
    sculpture.style.setProperty('--hero-py', `${currentY.toFixed(2)}px`);

    if (Math.abs(targetX - currentX) > 0.05 || Math.abs(targetY - currentY) > 0.05) {
      rafId = window.requestAnimationFrame(animate);
    } else {
      rafId = 0;
    }
  };

  const schedule = () => {
    if (!rafId) rafId = window.requestAnimationFrame(animate);
  };

  hero.addEventListener(
    'pointermove',
    (e) => {
      const rect = hero.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const nx = (e.clientX - rect.left) / rect.width - 0.5;
      const ny = (e.clientY - rect.top) / rect.height - 0.5;
      targetX = Math.max(-MAX_OFFSET, Math.min(MAX_OFFSET, nx * MAX_OFFSET * 2));
      targetY = Math.max(-MAX_OFFSET, Math.min(MAX_OFFSET, ny * MAX_OFFSET * 2));
      schedule();
    },
    { passive: true }
  );

  hero.addEventListener(
    'pointerleave',
    () => {
      targetX = 0;
      targetY = 0;
      schedule();
    },
    { passive: true }
  );
}

function initLiquidButtons(): void {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  const selector = '.btn-primary, .cta-banner .btn-white';
  const setCoords = (btn: HTMLElement, clientX: number, clientY: number) => {
    const rect = btn.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width, clientX - rect.left));
    const y = Math.max(0, Math.min(rect.height, clientY - rect.top));
    btn.style.setProperty('--btn-x', `${x.toFixed(1)}px`);
    btn.style.setProperty('--btn-y', `${y.toFixed(1)}px`);
  };

  // Ensure plain trailing arrows (↗ / →) animate smoothly without changing labels
  document.querySelectorAll<HTMLElement>(selector).forEach((btn) => {
    if (btn.querySelector('.btn-arrow, span[aria-hidden="true"]')) return;
    btn.childNodes.forEach((node) => {
      if (node.nodeType === Node.TEXT_NODE && /[↗→]/.test(node.textContent ?? '')) {
        const text = node.textContent ?? '';
        const match = text.match(/^(.*?)([↗→])(.*)$/s);
        if (!match) return;
        const frag = document.createDocumentFragment();
        if (match[1]) frag.appendChild(document.createTextNode(match[1]));
        const arrow = document.createElement('span');
        arrow.className = 'btn-arrow';
        arrow.setAttribute('aria-hidden', 'true');
        arrow.textContent = match[2];
        frag.appendChild(arrow);
        if (match[3]) frag.appendChild(document.createTextNode(match[3]));
        node.parentNode?.replaceChild(frag, node);
      }
    });
  });

  document.addEventListener(
    'pointerenter',
    (e) => {
      const target = e.target as HTMLElement | null;
      const btn = target?.closest?.(selector) as HTMLElement | null;
      if (btn) setCoords(btn, e.clientX, e.clientY);
    },
    true
  );

  document.addEventListener(
    'pointermove',
    (e) => {
      const target = e.target as HTMLElement | null;
      const btn = target?.closest?.(selector) as HTMLElement | null;
      if (btn) setCoords(btn, e.clientX, e.clientY);
    },
    { passive: true }
  );
}

function initHeaderAdaptiveContrast(): void {
  const header = document.getElementById('siteHeader');
  if (!header) return;

  const brand = header.querySelector<HTMLElement>('.brand');
  const navLinks = Array.from(header.querySelectorAll<HTMLAnchorElement>('.primary-nav a'));

  const isDarkColor = (rgbStr: string): boolean => {
    const m = rgbStr.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([0-9.]+))?\)/);
    if (!m) return false;
    const alpha = m[4] !== undefined ? parseFloat(m[4]) : 1;
    if (alpha < 0.25) return false;
    const r = parseInt(m[1], 10);
    const g = parseInt(m[2], 10);
    const b = parseInt(m[3], 10);
    const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return luminance < 0.46;
  };

  const sampleOverDark = (el: HTMLElement): boolean => {
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return false;

    const points: Array<[number, number]> = [
      [rect.left + rect.width * 0.25, rect.top + rect.height * 0.5],
      [rect.left + rect.width * 0.5, rect.top + rect.height * 0.5],
      [rect.left + rect.width * 0.75, rect.top + rect.height * 0.5],
    ];

    for (const [x, y] of points) {
      const stack = document.elementsFromPoint(x, y);
      for (const hit of stack) {
        if (header.contains(hit) || hit === header) continue;
        const tag = hit.tagName;
        const cs = window.getComputedStyle(hit);
        if (
          tag === 'H1' ||
          tag === 'H2' ||
          tag === 'H3' ||
          tag === 'STRONG' ||
          hit.classList.contains('story-statement') ||
          hit.classList.contains('metric-value')
        ) {
          if (isDarkColor(cs.color)) return true;
        }
        if (isDarkColor(cs.backgroundColor)) return true;
        if (hit.classList.contains('section-dark')) return true;
        // Stop once we hit an opaque light section background
        const bgMatch = cs.backgroundColor.match(/rgba?\(\d+,\s*\d+,\s*\d+(?:,\s*([0-9.]+))?\)/);
        if (bgMatch && (bgMatch[1] === undefined || parseFloat(bgMatch[1]) > 0.85)) {
          break;
        }
      }
    }
    return false;
  };

  let rafId = 0;
  const update = () => {
    rafId = 0;
    if (brand) {
      brand.classList.toggle('over-dark', sampleOverDark(brand));
    }
    navLinks.forEach((link) => {
      link.classList.toggle('over-dark', sampleOverDark(link));
    });
  };

  const schedule = () => {
    if (!rafId) rafId = window.requestAnimationFrame(update);
  };

  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule, { passive: true });
  schedule();
}

function initStoryTyping(): void {
  const el = document.querySelector<HTMLElement>('.story-statement');
  if (!el) return;

  const fullText = (el.textContent || '').replace(/\s+/g, ' ').trim();
  if (!fullText) return;

  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    return;
  }

  // Reserve exact height with invisible ghost so the section never jumps
  const wrap = document.createElement('span');
  wrap.className = 'story-typing-wrap';

  const ghost = document.createElement('span');
  ghost.className = 'story-typing-ghost';
  ghost.setAttribute('aria-hidden', 'true');
  ghost.textContent = fullText;

  const live = document.createElement('span');
  live.className = 'story-typing-live';
  live.setAttribute('aria-label', fullText);

  const textNode = document.createTextNode('');
  const cursor = document.createElement('span');
  cursor.className = 'story-cursor';
  cursor.setAttribute('aria-hidden', 'true');

  live.appendChild(textNode);
  live.appendChild(cursor);
  wrap.appendChild(ghost);
  wrap.appendChild(live);

  el.textContent = '';
  el.appendChild(wrap);

  let started = false;
  const startTyping = () => {
    if (started) return;
    started = true;
    let i = 0;
    const step = () => {
      i += 1;
      textNode.textContent = fullText.slice(0, i);
      if (i < fullText.length) {
        const ch = fullText[i - 1];
        const delay = ch === '.' || ch === ':' ? 95 : ch === ',' ? 55 : 18;
        window.setTimeout(step, delay);
      } else {
        window.setTimeout(() => {
          cursor.classList.add('is-done');
        }, 700);
      }
    };
    step();
  };

  const io = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          startTyping();
          io.unobserve(entry.target);
        }
      });
    },
    { threshold: 0.35 }
  );
  io.observe(el);
}

function initOffscreenAnimationPause(): void {
  if (!('IntersectionObserver' in window)) return;
  const sections = document.querySelectorAll<HTMLElement>(
    '.hero, .page-hero, .section-light, .section-mint, .cta-banner'
  );
  if (sections.length === 0) return;

  const io = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        entry.target.classList.toggle('anim-paused', !entry.isIntersecting);
      });
    },
    { rootMargin: '80px 0px' }
  );
  sections.forEach((el) => io.observe(el));
}

function initScrollReveal(): void {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const targets = document.querySelectorAll<HTMLElement>(
    '.metric-card, .service-card, .team-card, .faq-item, .stage-btn, .advisor-card, .story-statement'
  );
  targets.forEach((el, i) => {
    el.classList.add('reveal-item');
    el.style.setProperty('--reveal-delay', `${(i % 4) * 55}ms`);
  });

  const io = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add('in-view');
          io.unobserve(entry.target);
        }
      });
    },
    { threshold: 0.14, rootMargin: '0px 0px -24px 0px' }
  );
  targets.forEach((el) => io.observe(el));
}

document.addEventListener('DOMContentLoaded', () => {
  const activePage = (document.body.dataset.page as PageKey) || 'home';
  mountShell(activePage);

  renderServices('all');
  initServiceTabs();
  void renderProjectTrack();
  renderProjectsGrid();
  initProjectCarousel();
  renderPipeline();
  const pipelineNav = document.getElementById('pipelineNav');
  if (pipelineNav) wireKeyboardTabs(pipelineNav, '[data-stage-idx]', 'vertical');
  void renderTeam();
  renderReview();
  initReviewInteractions();
  renderFaqs();
  initAdvisor();
  initChrome();
  initLiquidButtons();
  initHeaderAdaptiveContrast();
  if (activePage === 'home') {
    initHeroSculptureParallax();
    initIntroScreen(() => {
      initHeroLenisIntro();
    });
    initScrollSpy();
  }
  initCounters();
  initStoryTyping();
  initOffscreenAnimationPause();
  initScrollReveal();
  initOutboundTracking();
  const enquiryModal = initEnquiryModal(SERVICES, CONTACT.whatsappUrl);

  /**
   * Single updater for live published revisions (A1.9, A1.11).
   * Compares revision IDs, updates all dependent renderers, clamps indices, and ignores stale responses.
   */
  function applyPublishedSite(fresh: CmsState, revisionId: string | null, seq: number): void {
    if (seq < appliedSequence) return;
    if (revisionId !== null && revisionId === currentPublicRevisionId) return;
    appliedSequence = seq;
    currentPublicRevisionId = revisionId;

    SERVICES = fresh.services;
    PROJECTS = fresh.projects;
    PIPELINE_STAGES = fresh.pipeline;
    TEAM = fresh.team;
    TESTIMONIALS = fresh.testimonials;
    FAQS = fresh.faqs;
    ADVISOR_KB = fresh.advisorKb;

    if (activeServiceFilter !== 'all' && !SERVICES.some((s) => s.id === activeServiceFilter)) {
      activeServiceFilter = 'all';
    }
    activeProjectIdx = PROJECTS.length === 0 ? 0 : Math.max(0, Math.min(PROJECTS.length - 1, activeProjectIdx));
    activeStageIdx = PIPELINE_STAGES.length === 0 ? 0 : Math.max(0, Math.min(PIPELINE_STAGES.length - 1, activeStageIdx));
    activeReviewIdx = TESTIMONIALS.length === 0 ? 0 : Math.max(0, Math.min(TESTIMONIALS.length - 1, activeReviewIdx));

    renderServiceTabs();
    renderServices(activeServiceFilter);
    void renderProjectTrack();
    renderProjectsGrid();
    renderPipeline();
    void renderTeam();
    renderReview();
    renderFaqs();
    enquiryModal.updateServices(SERVICES, CONTACT.whatsappUrl);
  }

  // Refresh public collections from GET /api/v1/site; retain approved snapshot on failure (A1.10).
  const fetchSeq = appliedSequence + 1;
  void fetchPublicSiteWithFallback().then(({ source, state: fresh, revision }) => {
    if (source !== 'api') return;
    applyPublishedSite(fresh, revision, fetchSeq);
  });
});
