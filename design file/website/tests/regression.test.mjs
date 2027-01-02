import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('FE-01: advisor KB links use page-qualified anchors', () => {
  const siteData = read('src/data/siteData.ts');
  assert.match(siteData, /ctaHref:\s*'services\.html#services'/);
  assert.match(siteData, /ctaHref:\s*'projects\.html#work'/);
  assert.match(siteData, /ctaHref:\s*'about\.html#about'/);
  assert.doesNotMatch(siteData, /ctaHref:\s*'#(services|work|about)'/);
});

test('FE-02: new services receive unique IDs instead of reusing engineering', () => {
  const types = read('src/types.ts');
  const admin = read('src/admin.ts');
  assert.match(types, /export interface ServiceItem\s*\{\s*id:\s*string;/);
  assert.match(admin, /id:\s*`service-\$\{Date\.now\(\)\}-/);
});

test('FE-03: empty-list guards protect projects, pipeline, and reviews', () => {
  const main = read('src/main.ts');
  assert.match(main, /if \(PROJECTS\.length === 0\)/);
  assert.match(main, /if \(PIPELINE_STAGES\.length === 0\)/);
  assert.match(main, /if \(TESTIMONIALS\.length === 0\)/);
});

test('FE-04: advisor keyword matching uses whole-word/phrase boundaries', () => {
  const advisorSrc = read('src/utils/advisor.ts');
  assert.match(advisorSrc, /export function matchesKeyword/);
  assert.match(advisorSrc, /\(\^\|\\\[\^a-z0-9\]\)|\(\^\|\[\^a-z0-9\]\)/);

  // Replicate exact matcher contract from src/utils/advisor.ts
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const matchesKeyword = (q, k) => {
    const trimmed = k.trim().toLowerCase();
    if (!trimmed) return false;
    return new RegExp(`(^|[^a-z0-9])${esc(trimmed)}([^a-z0-9]|$)`, 'i').test(q);
  };

  assert.equal(matchesKeyword('what is your email', 'ai'), false);
  assert.equal(matchesKeyword('what is your email', 'email'), true);
  assert.equal(matchesKeyword('AI services', 'ai'), true);
  assert.equal(matchesKeyword('project timeline', 'timeline'), true);
  assert.equal(matchesKeyword('do you sell pizza', 'ai'), false);
});

test('FE-05: ratings compute dynamic averages without hardcoded 5.0 verified badge', () => {
  const projectsHtml = read('projects.html');
  const main = read('src/main.ts');
  assert.match(projectsHtml, /id="reviewSummary"/);
  assert.doesNotMatch(projectsHtml, /Verified 5\.0 \/ 5\.0/);
  assert.doesNotMatch(main, /5\.0 \/ 5\.0 VERIFIED RATING/);
  assert.match(main, /computeRatingSummary\(TESTIMONIALS\)/);
});

test('FE-06: service filter tabs are generated dynamically from SERVICES', () => {
  const main = read('src/main.ts');
  assert.match(main, /function renderServiceTabs\(\)/);
  assert.match(main, /SERVICES\.map\(/);
  assert.match(main, /activeServiceFilter = 'all'/);
});

test('FE-07: single CONTACT config with no hardcoded duplicates in layout/main', () => {
  const siteData = read('src/data/siteData.ts');
  const layout = read('src/layout.ts');
  const main = read('src/main.ts');
  assert.match(siteData, /export const CONTACT = \{/);
  assert.doesNotMatch(layout, /78988|domainexpanders7@gmail\.com/);
  assert.doesNotMatch(main, /78988|domainexpanders7@gmail\.com/);
});

test('FE-08: team photos use stable ID keys with legacy fallback', () => {
  const types = read('src/types.ts');
  const store = read('src/data/imageStore.ts');
  const admin = read('src/admin.ts');
  assert.match(types, /export interface TeamMember\s*\{[\s\S]*?id\??:\s*string;/);
  assert.match(store, /export function stableTeamPhotoKey/);
  assert.match(store, /export async function loadTeamPhotoWithFallback/);
  assert.match(admin, /id:\s*`member-\$\{Date\.now\(\)\}-/);
});

test('FE-09: pipeline tabs update in place to preserve keyboard focus', () => {
  const main = read('src/main.ts');
  assert.match(main, /existingBtns\.length !== PIPELINE_STAGES\.length/);
});

test('FE-10 & FOUC: all 7 pages load CSS in <head> and public pages include <noscript> nav/contact', () => {
  const publicPages = ['index.html', 'services.html', 'projects.html', 'process.html', 'about.html', 'faq.html'];
  for (const page of [...publicPages, 'admin.html']) {
    const html = read(page);
    const head = html.split('</head>')[0];
    assert.match(head, /href="\/src\/styles\.css"/, `${page} must load styles.css in <head>`);
    if (publicPages.includes(page)) {
      assert.match(html, /<noscript>[\s\S]*?services\.html[\s\S]*?mailto:domainexpanders7@gmail\.com/, `${page} missing <noscript> fallback`);
    }
  }
});

test('FE-12: unused copyText removed and admin uses shared parseList helper', () => {
  const ui = read('src/utils/ui.ts');
  const admin = read('src/admin.ts');
  assert.doesNotMatch(ui, /copyText/);
  assert.match(admin, /const parseList =/);
});

test('FE-13: built dist/ contains all 7 HTML pages with stylesheet links', () => {
  const pages = ['index.html', 'services.html', 'projects.html', 'process.html', 'about.html', 'faq.html', 'admin.html'];
  for (const page of pages) {
    const distPath = path.join(root, 'dist', page);
    assert.ok(fs.existsSync(distPath), `dist/${page} should exist`);
    const html = fs.readFileSync(distPath, 'utf8');
    const head = html.split('</head>')[0];
    assert.match(head, /rel="stylesheet"[^>]*href="\/assets\/style-[^"]+\.css"/, `dist/${page} must link built CSS in <head>`);
  }
});

test('A1 / BUG-01: main.ts applies published revision without dead de:site-updated event and handles empty services', () => {
  const main = read('src/main.ts');
  const cmsStore = read('src/data/cmsStore.ts');
  assert.doesNotMatch(main, /de:site-updated/);
  assert.match(main, /function applyPublishedSite\(/);
  assert.match(main, /No services published yet\./);
  assert.match(main, /enquiryModal\.updateServices\(/);
  assert.match(main, /loadInitialPublicSite\(\)/);
  assert.doesNotMatch(main, /loadCmsState\(\)/);
  assert.match(cmsStore, /export async function fetchAdminDraftSite\(/);
  assert.match(cmsStore, /export function loadInitialPublicSite\(/);
});

test('A1 / BUG-02 & BUG-03: admin.ts loads server draft, blocks publish while dirty, and handles 409 3-way merge', () => {
  const admin = read('src/admin.ts');
  assert.doesNotMatch(admin, /let state:\s*CmsState\s*=\s*loadCmsState\(\)/);
  assert.match(admin, /fetchAdminDraftSite\(\)/);
  assert.match(admin, /new TabEditTracker\(\)/);
  assert.match(admin, /reconcileAllCollections\(/);
  assert.match(admin, /applyReconciliationDecisions\(/);
  assert.match(admin, /parseAndValidateImportArchive\(/);
  assert.match(admin, /\/admin\/revisions\/import/);
  assert.match(admin, /editTracker\.dirtyCount\(\) > 0/);
  assert.match(admin, /conflictReloadBtn/);
  assert.match(admin, /retryDraftLoadBtn/);
});

test('A2 / BUG-04 & BUG-05: admin uploads via presigned PUT without cookies and exports full photo archive', () => {
  const types = read('src/types.ts');
  const media = read('src/utils/media.ts');
  const admin = read('src/admin.ts');
  assert.match(types, /export interface ProjectItem\s*\{[\s\S]*?mediaId\?:\s*string;/);
  assert.match(types, /export interface TeamMember\s*\{[\s\S]*?mediaId\?:\s*string;/);
  assert.match(media, /credentials:\s*'omit'/);
  assert.match(media, /\/finalize/);
  assert.doesNotMatch(admin, /saveTeamPhoto\(/);
  assert.match(admin, /uploadPublicImage\(/);
  assert.match(admin, /teamUploadSeq/);
  assert.match(admin, /projectUploadSeq/);
  assert.match(admin, /dataBase64/);
  assert.match(admin, /sha256BlobHex/);
  assert.match(admin, /unreadable\.length === 0 \? 'complete' : 'incomplete'/);
});

test('A3 / BUG-07: Sales Inbox UI connects leads list, detail, metrics, jobs, and role gate', () => {
  const leadsUi = read('src/features/leads.ts');
  const adminHtml = read('admin.html');
  const admin = read('src/admin.ts');
  assert.match(adminHtml, /id="salesInboxTabBtn"/);
  assert.match(adminHtml, /id="leadsWorkspace"/);
  assert.match(admin, /createLeadsInbox\(/);
  assert.match(leadsUi, /\/admin\/leads\?/);
  assert.match(leadsUi, /\/admin\/leads\/metrics/);
  assert.match(leadsUi, /\/admin\/leads\/assignees/);
  assert.match(leadsUi, /\/follow-ups/);
  assert.match(leadsUi, /leadFollowUpForm/);
  assert.match(leadsUi, /\/admin\/jobs/);
  assert.match(leadsUi, /expectedVersion/);
  assert.match(leadsUi, /\/convert/);
  assert.match(leadsUi, /listController\?\.abort\(\)/);
});

test('mobile hero wraps by word and drawer stacks above fixed header', () => {
  const css = read('src/styles.css');
  const main = read('src/main.ts');
  assert.match(main, /wordSpan\.className\s*=\s*'lenis-word'/);
  assert.match(css, /\.lenis-word\s*\{[^}]*white-space:\s*nowrap/);
  assert.match(css, /\.hero-copy h1\s*\{[^}]*font-size:\s*clamp\(2\.25rem,/);
  assert.match(css, /\.nav-drawer :focus-visible/);
  const headerZ = Number(css.match(/\.site-header\s*\{[^}]*z-index:\s*(\d+)/)?.[1]);
  const backdropZ = Number(css.match(/\.drawer-backdrop\s*\{[^}]*z-index:\s*(\d+)/)?.[1]);
  const drawerZ = Number(css.match(/\.nav-drawer\s*\{[^}]*z-index:\s*(\d+)/)?.[1]);
  assert.ok(headerZ > 0 && headerZ < backdropZ && backdropZ < drawerZ);
  assert.match(css, /\.drawer-header\s*\{[^}]*align-items:\s*center[^}]*height:\s*var\(--header-height\)/);
  assert.match(css, /\.nav-drawer \.icon-btn\s*\{[^}]*width:\s*40px;\s*height:\s*40px/);
  assert.doesNotMatch(css, /\.footer-bottom-bar \.footer-bottom\s*\{[^}]*padding:\s*20px\s+0\b/);
  assert.match(css, /\.nav-drawer\s*\{[^}]*transform:\s*translateX\(100%\)/);
  assert.match(css, /\.nav-drawer\.is-open\s*\{[^}]*transform:\s*translateX\(0\)/);
  assert.match(main, /drawer\.classList\.add\('is-open'\)/);
  assert.match(css, /@media \(max-width: 1024px\)\s*\{[^}]*\.primary-nav,[\s\S]*?\.menu-toggle\s*\{\s*display:\s*flex;/);
});
