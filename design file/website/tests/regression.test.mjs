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
