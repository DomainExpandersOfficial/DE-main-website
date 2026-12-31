import { CONTACT } from './data/siteData';
import { waUrl } from './utils/ui';

export type PageKey = 'home' | 'services' | 'projects' | 'process' | 'about' | 'faq';

const NAV_ITEMS: { key: PageKey; label: string; href: string; num: string; desc: string }[] = [
  { key: 'services', label: 'Services', href: 'services.html', num: '01', desc: 'AI agents, cloud backends & automation' },
  { key: 'projects', label: 'Projects', href: 'projects.html', num: '02', desc: 'Enterprise SaaS, ERPs & booking systems' },
  { key: 'process', label: 'Process', href: 'process.html', num: '03', desc: 'From discovery audit to autonomous scale' },
  { key: 'about', label: 'About Us', href: 'about.html', num: '04', desc: 'Leadership & core team behind Domain Expanders' },
  { key: 'faq', label: 'FAQ', href: 'faq.html', num: '05', desc: 'Timelines, architecture & delivery scopes' },
];

export function mountShell(activePage: PageKey): void {
  const headerMount = document.getElementById('shell-header');
  const footerMount = document.getElementById('shell-footer');

  const navLinks = NAV_ITEMS.map(
    (item) =>
      `<a href="${item.href}" class="${activePage === item.key ? 'active' : ''}" ${
        activePage === item.key ? 'aria-current="page"' : ''
      }>${item.label}</a>`
  ).join('');

  const drawerLinks = [
    `<a href="index.html" class="drawer-item ${activePage === 'home' ? 'active' : ''}">
      <span class="drawer-num">00</span>
      <span class="drawer-copy"><strong>Home</strong><small>Overview &amp; verified scale metrics</small></span>
      <span class="drawer-arrow" aria-hidden="true">→</span>
    </a>`,
    ...NAV_ITEMS.map(
      (item) => `
      <a href="${item.href}" class="drawer-item ${activePage === item.key ? 'active' : ''}">
        <span class="drawer-num">${item.num}</span>
        <span class="drawer-copy"><strong>${item.label}</strong><small>${item.desc}</small></span>
        <span class="drawer-arrow" aria-hidden="true">→</span>
      </a>`
    ),
  ].join('');

  const startProjectUrl = waUrl("Hi Domain Expanders! I want to start a project with you. Let's talk!");

  if (headerMount) {
    headerMount.innerHTML = `
      <a class="skip-link" href="#main-content">Skip to main content</a>
      <div class="scroll-progress" id="scrollProgress" aria-hidden="true"></div>

      <header class="site-header" id="siteHeader">
        <div class="container header-inner">
          <a href="index.html" class="brand" aria-label="Domain Expanders Home">
            <span class="brand-mark brand-mark-logo" aria-hidden="true">
              <img src="/logo.jpg" alt="" class="brand-logo-img" />
            </span>
            <span class="brand-text">
              <span class="brand-name">Domain <span>Expanders</span></span>
              <span class="brand-sub">YOUR DOMAIN. YOUR EMPIRE.</span>
            </span>
          </a>

          <nav class="primary-nav" aria-label="Primary Navigation">
            ${navLinks}
          </nav>

          <div class="header-actions">
            <a class="btn btn-primary btn-sm header-cta" href="${startProjectUrl}" target="_blank" rel="noopener noreferrer">
              Start a Project
              <span aria-hidden="true">↗</span>
            </a>
            <button class="menu-toggle" id="menuToggle" type="button" aria-label="Open navigation menu" aria-expanded="false" aria-controls="mobileDrawer">
              <span></span><span></span><span></span>
            </button>
          </div>
        </div>
      </header>

      <div class="drawer-backdrop" id="drawerBackdrop" hidden></div>
      <aside class="nav-drawer" id="mobileDrawer" role="dialog" aria-modal="true" aria-label="Navigation Directory" hidden>
        <div class="drawer-header">
          <div class="brand">
            <span class="brand-name">Domain <span>Expanders</span></span>
            <span class="drawer-kicker">NAVIGATION DIRECTORY</span>
          </div>
          <button type="button" class="icon-btn" id="drawerClose" aria-label="Close navigation menu">✕</button>
        </div>
        <div class="drawer-list">${drawerLinks}</div>
        <div class="drawer-footer">
          <p class="drawer-kicker">CHANNELS &amp; SOCIALS</p>
          <div class="drawer-channels">
            <a href="${CONTACT.whatsappUrl}" target="_blank" rel="noopener noreferrer">WhatsApp ↗</a>
            <a href="mailto:${CONTACT.email}">Email</a>
            <a href="${CONTACT.linkedinUrl}" target="_blank" rel="noopener noreferrer">LinkedIn ↗</a>
            <a href="${CONTACT.githubUrl}" target="_blank" rel="noopener noreferrer">GitHub ↗</a>
          </div>
          <div class="drawer-status">
            <span>YOUR DOMAIN. YOUR EMPIRE.</span>
            <span class="status-live">● 99.9% UPTIME</span>
          </div>
        </div>
      </aside>
    `;
  }

  if (footerMount) {
    footerMount.innerHTML = `
      <section class="cta-banner">
        <div class="container cta-banner-inner">
          <div>
            <span class="mono-label text-white-80">ENGINEERING PIPELINE • GUARANTEED 24H SLA</span>
            <h2>Ready to command the scale you deserve?</h2>
          </div>
          <div class="cta-banner-actions">
            <a class="btn btn-white" href="${startProjectUrl}" target="_blank" rel="noopener noreferrer">
              Start a Project ↗
            </a>
          </div>
        </div>
      </section>

      <footer class="site-footer" id="contact">
        <div class="container">
          <div class="contact-cards">
            <a class="contact-card" href="mailto:${CONTACT.email}">
              <span class="mono-label">EMAIL DIRECT</span>
              <strong>${CONTACT.email}</strong>
              <span class="contact-arrow" aria-hidden="true">↗</span>
            </a>
            <a class="contact-card" href="${CONTACT.whatsappUrl}" target="_blank" rel="noopener noreferrer">
              <span class="mono-label">WHATSAPP CHAT</span>
              <strong class="tabular-nums">${CONTACT.phoneDisplay}</strong>
              <span class="contact-arrow" aria-hidden="true">↗</span>
            </a>
            <a class="contact-card" href="${CONTACT.linkedinUrl}" target="_blank" rel="noopener noreferrer">
              <span class="mono-label">LINKEDIN NETWORK</span>
              <strong>${CONTACT.linkedinHandle}</strong>
              <span class="contact-arrow" aria-hidden="true">↗</span>
            </a>
            <a class="contact-card" href="${CONTACT.githubUrl}" target="_blank" rel="noopener noreferrer">
              <span class="mono-label">GITHUB REPO</span>
              <strong>${CONTACT.githubHandle}</strong>
              <span class="contact-arrow" aria-hidden="true">↗</span>
            </a>
          </div>

          <div class="footer-grid">
            <div class="footer-brand">
              <a href="index.html" class="brand">
                <span class="brand-mark brand-mark-logo" aria-hidden="true">
                  <img src="/logo.jpg" alt="" class="brand-logo-img" />
                </span>
                <span class="brand-name">Domain <span>Expanders</span></span>
              </a>
              <p class="footer-tagline">YOUR DOMAIN. YOUR EMPIRE.</p>
              <p class="footer-desc">Architects of autonomous AI workflows, resilient cloud platforms, and algorithmic growth engines.</p>
              <div class="footer-badges">
                <span>SOVEREIGN ARCHITECTURE</span>
                <span>ZERO TECH DEBT</span>
              </div>
              <div class="footer-socials">
                <a href="${CONTACT.xUrl}" target="_blank" rel="noopener noreferrer">X / Twitter ↗</a>
                <a href="${CONTACT.instagramUrl}" target="_blank" rel="noopener noreferrer">Instagram ↗</a>
              </div>
            </div>

            <div class="footer-col">
              <h3>Capabilities <span class="mono-dim">05 MODULES</span></h3>
              <ul>
                <li><a href="services.html">Marketing Systems &amp; SEO →</a></li>
                <li><a href="services.html">AI Integration &amp; Agents <span class="ver-chip">V2.4</span> →</a></li>
                <li><a href="services.html">Distributed Engineering →</a></li>
                <li><a href="services.html">Multi-Tenant SaaS →</a></li>
                <li><a href="services.html">Autonomous AI Workflows →</a></li>
              </ul>
              <p class="col-foot"><span>FULL-STACK</span><span class="status-live">● ACTIVE</span></p>
            </div>

            <div class="footer-col">
              <h3>Platform <span class="mono-dim">PAGES</span></h3>
              <ul>
                <li><a href="index.html">Home →</a></li>
                <li><a href="projects.html">Our Work →</a></li>
                <li><a href="process.html">Methodology →</a></li>
                <li><a href="about.html">About Us / Team →</a></li>
                <li><a href="faq.html">FAQ →</a></li>
                <li><a href="#contact">Contact Pod →</a></li>
                <li><a href="#enquiry" data-open-enquiry>Written Enquiry →</a></li>
              </ul>
              <p class="col-foot"><span>SPRINT CYCLE</span><span class="text-cyan">4–6 WKS</span></p>
            </div>
          </div>

        </div>

        <div class="footer-bottom-bar">
          <div class="container footer-bottom">
            <div class="legal-links">
              <button type="button" class="legal-btn" data-legal="imprint">Imprint</button>
              <span aria-hidden="true">|</span>
              <button type="button" class="legal-btn" data-legal="security">Security</button>
              <span aria-hidden="true">|</span>
              <button type="button" class="legal-btn" data-legal="privacy">Privacy</button>
              <span aria-hidden="true">|</span>
              <button type="button" class="legal-btn" data-legal="vulnerability">Report a vulnerability</button>
            </div>
            <p>© 2026 Domain Expanders — All rights reserved. • India</p>
          </div>
        </div>
      </footer>

      <div class="modal-backdrop" id="detailModal" role="dialog" aria-modal="true" aria-labelledby="modalTitle" hidden>
        <div class="modal-card">
          <div class="modal-head">
            <span class="mono-label text-cyan" id="modalEyebrow">SPECIFICATIONS</span>
            <button type="button" class="icon-btn-dark" id="modalClose" aria-label="Close modal">✕</button>
          </div>
          <div class="modal-body" id="modalBody"></div>
        </div>
      </div>

      <div class="toast" id="toast" role="status" aria-live="polite" hidden></div>
    `;
  }
}
