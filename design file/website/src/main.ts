import './styles.css';
import { mountShell, type PageKey } from './layout';
import { loadCmsState } from './data/cmsStore';
import { getTeamPhoto, projectPhotoKey, teamPhotoKey } from './data/imageStore';
import { LEGAL_DOCS } from './data/siteData';
import type { LegalDoc } from './types';
import { escapeHtml, waUrl, wireKeyboardTabs } from './utils/ui';

const CMS = loadCmsState();
const SERVICES = CMS.services;
const PROJECTS = CMS.projects;
const PIPELINE_STAGES = CMS.pipeline;
const TEAM = CMS.team;
const TESTIMONIALS = CMS.testimonials;
const FAQS = CMS.faqs;
const ADVISOR_KB = CMS.advisorKb;

let activeProjectIdx = 0;
let activeStageIdx = 0;
let activeReviewIdx = 0;
let lastFocusedEl: HTMLElement | null = null;

// ==========================================================================
// SERVICES (Cisco Underline Tabs + HCLTech Accent Cards)
// ==========================================================================
function renderServices(filter: string = 'all'): void {
  const grid = document.getElementById('servicesGrid');
  if (!grid) return;
  const list = filter === 'all' ? SERVICES : SERVICES.filter((s) => s.id === filter);

  grid.innerHTML = list
    .map(
      (s) => `
      <article class="service-card">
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
}

function initServiceTabs(): void {
  const bar = document.querySelector('.tabs-bar');
  const tabs = document.querySelectorAll<HTMLButtonElement>('[data-service-tab]');
  tabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      tabs.forEach((t) => {
        t.classList.remove('active');
        t.setAttribute('aria-selected', 'false');
        t.setAttribute('tabindex', '-1');
      });
      tab.classList.add('active');
      tab.setAttribute('aria-selected', 'true');
      tab.setAttribute('tabindex', '0');
      renderServices(tab.dataset.serviceTab ?? 'all');
    });
  });
  if (bar) wireKeyboardTabs(bar, '[data-service-tab]', 'horizontal');
}

// ==========================================================================
// PROJECTS HORIZONTAL SIDE-SCROLL TRACK (Snap + Drag + Arrows + Synced Tabs)
// ==========================================================================
async function renderProjectTrack(): Promise<void> {
  const track = document.getElementById('projectSpotlight');
  if (!track) return;

  const resolvedImages = await Promise.all(
    PROJECTS.map(async (p, i) => {
      const blob = await getTeamPhoto(projectPhotoKey(p.id, i)).catch(() => undefined);
      return blob ? URL.createObjectURL(blob) : p.imageUrl;
    })
  );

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
  if (!track) return;

  document.getElementById('prevProject')?.addEventListener('click', () => {
    scrollToProject((activeProjectIdx - 1 + PROJECTS.length) % PROJECTS.length);
  });
  document.getElementById('nextProject')?.addEventListener('click', () => {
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

  grid.innerHTML = PROJECTS.map(
    (p, i) => `
      <button type="button" class="project-tile ${i === activeProjectIdx ? 'active' : ''}" data-project-idx="${i}" aria-pressed="${i === activeProjectIdx}">
        <span class="project-tile-num">${escapeHtml(p.number)} // ${escapeHtml(p.tags[0])}</span>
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
function renderPipeline(): void {
  const nav = document.getElementById('pipelineNav');
  const detail = document.getElementById('pipelineDetail');
  if (!nav || !detail) return;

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

  const s = PIPELINE_STAGES[activeStageIdx];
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

  nav.querySelectorAll<HTMLButtonElement>('[data-stage-idx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeStageIdx = Number(btn.dataset.stageIdx);
      renderPipeline();
    });
  });
}

// ==========================================================================
// TEAM (#about)
// ==========================================================================
async function renderTeam(): Promise<void> {
  const grid = document.getElementById('teamGrid');
  if (!grid) return;

  const resolvedPhotos = await Promise.all(
    TEAM.map(async (m, i) => {
      const blob = await getTeamPhoto(teamPhotoKey(m.email, i)).catch(() => undefined);
      return blob ? URL.createObjectURL(blob) : m.photoUrl;
    })
  );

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
  if (!stage || !counter) return;

  const r = TESTIMONIALS[activeReviewIdx];
  stage.innerHTML = `
    <div class="review-stars" aria-label="${r.rating} out of 5 stars">${'★'.repeat(r.rating)}</div>
    <span class="review-badge">5.0 / 5.0 VERIFIED RATING</span>
    <p class="review-quote">${escapeHtml(r.note)}</p>
    <div class="review-author">
      <div class="review-initials" aria-hidden="true">${escapeHtml(r.initials)}</div>
      <div>
        <strong>${escapeHtml(r.author)}</strong>
        <span>${escapeHtml(r.company)}</span>
      </div>
    </div>
  `;
  counter.textContent = `0${activeReviewIdx + 1} / 0${TESTIMONIALS.length}`;
}

function initReviewInteractions(): void {
  const next = () => {
    activeReviewIdx = (activeReviewIdx + 1) % TESTIMONIALS.length;
    renderReview();
  };
  const prev = () => {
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
    const q = query.trim().toLowerCase();
    if (!q) return;

    const match =
      ADVISOR_KB.find((item) => item.keys.some((k) => q.includes(k))) ?? {
        tag: 'DIRECT ADVISORY',
        answer:
          'We engineer tailored ERPs, autonomous AI agent workflows, marketing engines, and multi-tenant SaaS platforms (typically delivered in 4–6 weeks). Reach our core pod directly on WhatsApp (+91 78988 32506) or domainexpanders7@gmail.com for a custom architecture breakdown.',
        ctaText: 'Message our core pod ↗',
        ctaHref: waUrl(`Hi Domain Expanders! Question: ${query}`),
      };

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
      <a class="btn btn-primary btn-sm" href="mailto:domainexpanders7@gmail.com">
        Contact domainexpanders7@gmail.com ↗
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

  const setDrawer = (open: boolean) => {
    if (!drawer || !backdrop || !toggle) return;
    drawer.hidden = !open;
    backdrop.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    document.body.style.overflow = open ? 'hidden' : '';
    if (open) closeBtn?.focus();
    else toggle.focus();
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
      if (drawer && !drawer.hidden) setDrawer(false);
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
      for (const ch of text) {
        if (ch === ' ') {
          frag.appendChild(document.createTextNode(' '));
        } else {
          const span = document.createElement('span');
          span.className = 'lenis-char';
          span.setAttribute('aria-hidden', 'true');
          span.style.setProperty('--i', String(charIndex));
          span.textContent = ch;
          frag.appendChild(span);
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
  const line1 = document.getElementById('introLine1');
  const line2 = document.getElementById('introLine2');
  const cursor1 = document.getElementById('introCursor1');
  const cursor2 = document.getElementById('introCursor2');
  const skipBtn = document.getElementById('introSkip');

  if (!screen || !line1 || !line2 || !cursor1 || !cursor2) {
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
  const timers: number[] = [];

  const finish = () => {
    if (finished) return;
    finished = true;
    timers.forEach((id) => window.clearTimeout(id));
    document.body.classList.remove('intro-active');
    screen.classList.add('is-leaving');
    window.removeEventListener('keydown', onKey);
    onComplete();
    window.setTimeout(() => {
      screen.remove();
    }, 680);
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

  const text1 = 'hi';
  const text2 = 'welcome to domain expanders!';

  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    line1.textContent = text1;
    line2.textContent = text2;
    cursor1.hidden = true;
    cursor2.hidden = false;
    timers.push(window.setTimeout(finish, 900));
    return;
  }

  const typeText = (el: HTMLElement, text: string, speedMs: number, done: () => void) => {
    let i = 0;
    const step = () => {
      if (finished) return;
      i += 1;
      el.textContent = text.slice(0, i);
      if (i < text.length) {
        const ch = text[i - 1];
        const delay = ch === ' ' ? speedMs * 0.75 : speedMs + Math.random() * 28;
        timers.push(window.setTimeout(step, delay));
      } else {
        done();
      }
    };
    timers.push(window.setTimeout(step, speedMs));
  };

  timers.push(
    window.setTimeout(() => {
      typeText(line1, text1, 120, () => {
        timers.push(
          window.setTimeout(() => {
            if (finished) return;
            cursor1.hidden = true;
            cursor2.hidden = false;
            typeText(line2, text2, 58, () => {
              timers.push(window.setTimeout(finish, 820));
            });
          }, 340)
        );
      });
    }, 260)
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
  initHeaderAdaptiveContrast();
  if (activePage === 'home') {
    initIntroScreen(() => {
      initHeroLenisIntro();
    });
    initScrollSpy();
  }
  initCounters();
  initStoryTyping();
  initScrollReveal();
});
