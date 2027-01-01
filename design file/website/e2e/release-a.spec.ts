import crypto from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

// Valid 1x1 PNG (67 bytes) for deterministic archive & upload verification
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==',
  'base64'
);
const TINY_PNG_SHA = crypto.createHash('sha256').update(TINY_PNG).digest('hex');

const STAFF_USER = {
  id: 'owner-1',
  displayName: 'Owner One',
  roles: ['owner'],
  permissions: ['cms:read', 'cms:write', 'cms:publish', 'leads:read', 'leads:write', 'leads:convert'],
};

function makeSiteContent(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    services: [
      {
        id: 's1',
        number: '01',
        badge: 'orig badge',
        title: 'Service original',
        tagline: '',
        metrics: '',
        telemetry: '',
        description: '',
        capabilities: [],
      },
    ],
    projects: [
      {
        id: 'proj-1',
        number: '01',
        title: 'Project original',
        url: 'https://example.com',
        client: '',
        category: '',
        linkText: '',
        statShort: '',
        statLabel: '',
        metrics: '',
        external: false,
        description: '',
        tags: [],
        features: [],
        imageUrl: '',
      },
    ],
    pipeline: [],
    team: [
      {
        id: 'team-1',
        initials: 'A',
        name: 'Asha',
        role: 'Lead',
        email: 'asha@example.com',
        specialty: '',
        photoUrl: '',
      },
    ],
    testimonials: [],
    faqs: [
      {
        id: 'f1',
        category: 'General',
        highlight: '',
        question: 'Q original',
        answer: 'A original',
      },
    ],
    advisorKb: [],
    updatedAt: '2027-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeArchiveCounts(content: ReturnType<typeof makeSiteContent>, photosExported: number) {
  return {
    services: content.services.length,
    projects: content.projects.length,
    pipeline: content.pipeline.length,
    team: content.team.length,
    testimonials: content.testimonials.length,
    faqs: content.faqs.length,
    advisorKb: content.advisorKb.length,
    photosExported,
    photosUnreadable: 0,
  };
}

function wrapAdminSite(
  revisionId: string,
  revisionNumber: number,
  activeRevisionId: string | null,
  content: ReturnType<typeof makeSiteContent> | Record<string, unknown>
) {
  return {
    siteKey: 'default',
    activeRevisionId,
    draftRevisionId: revisionId,
    revision: {
      id: revisionId,
      revisionNumber,
      status: activeRevisionId !== null && revisionId === activeRevisionId ? 'PUBLISHED' : 'DRAFT',
      parentRevisionId: null,
      changeSummary: null,
      updatedAt: '2027-01-01T00:00:00.000Z',
      content,
    },
  };
}

async function mockAuth(page: Page) {
  await page.route('**/api/v1/me', async (route) => {
    await route.fulfill({ json: { user: STAFF_USER } });
  });
}

test('NEW-02 / T01B: typing during a delayed save keeps second edit unsaved and publish disabled', async ({ page }) => {
  await mockAuth(page);
  await page.route('**/api/v1/admin/site', async (route) => {
    await route.fulfill({ json: wrapAdminSite('rev-2', 2, 'rev-2', makeSiteContent()) });
  });

  const putBodies: Array<Record<string, unknown>> = [];
  let releaseFirstPut!: () => void;
  const firstPutPaused = new Promise<void>((resolve) => {
    releaseFirstPut = resolve;
  });
  let firstPutStarted!: () => void;
  const firstPutArrived = new Promise<void>((resolve) => {
    firstPutStarted = resolve;
  });

  await page.route('**/api/v1/admin/services', async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    putBodies.push(body);
    if (putBodies.length === 1) {
      firstPutStarted();
      await firstPutPaused;
      await route.fulfill({ json: { revisionId: 'rev-3', revisionNumber: 3 } });
      return;
    }
    await route.fulfill({ json: { revisionId: 'rev-4', revisionNumber: 4 } });
  });

  await page.goto('/admin.html');
  await expect(page.locator('#saveStatus')).toContainText('rev-2');

  const titleInput = page.locator('[data-field="title"]').first();
  await titleInput.fill('Edit One');
  await page.locator('#saveAllBtn').click();
  await firstPutArrived;

  // Edit again while the first PUT is still in flight
  await titleInput.fill('Edit Two');
  releaseFirstPut();

  await expect(page.locator('#saveStatus')).toContainText('Saved earlier edit');
  await expect(page.locator('#publishDraftBtn')).toBeDisabled();
  await expect(titleInput).toHaveValue('Edit Two');

  // Second save sends Edit Two against rev-3
  await page.locator('#saveAllBtn').click();
  await expect(page.locator('#saveStatus')).toContainText('rev-4');
  await expect(page.locator('#publishDraftBtn')).toBeEnabled();

  expect(putBodies[0].baseRevision).toBe('rev-2');
  expect((putBodies[0].items as Array<{ title: string }>)[0].title).toBe('Edit One');
  expect(putBodies[1].baseRevision).toBe('rev-3');
  expect((putBodies[1].items as Array<{ title: string }>)[0].title).toBe('Edit Two');
});

test('R3-01 / T01: resolving Services 409 reconciles dirty FAQ tab without losing colleague answer', async ({ page }) => {
  await mockAuth(page);
  let siteCalls = 0;
  const rev2 = makeSiteContent();
  const rev3 = makeSiteContent({
    services: [{ ...(rev2.services as Array<Record<string, unknown>>)[0], badge: 'other badge' }],
    faqs: [{ ...(rev2.faqs as Array<Record<string, unknown>>)[0], answer: 'A other editor' }],
    projects: [{ ...(rev2.projects as Array<Record<string, unknown>>)[0], title: 'Project server' }],
  });

  await page.route('**/api/v1/admin/site', async (route) => {
    siteCalls += 1;
    await route.fulfill({
      json: siteCalls === 1
        ? wrapAdminSite('rev-2', 2, 'rev-2', rev2)
        : wrapAdminSite('rev-3', 3, 'rev-2', rev3),
    });
  });

  const svcBodies: Array<Record<string, unknown>> = [];
  await page.route('**/api/v1/admin/services', async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    svcBodies.push(body);
    if (svcBodies.length === 1) {
      await route.fulfill({ status: 409, json: { error: { code: 'CONFLICT', message: 'Conflict' } } });
      return;
    }
    await route.fulfill({ json: { revisionId: 'rev-4', revisionNumber: 4 } });
  });

  const faqBodies: Array<Record<string, unknown>> = [];
  await page.route('**/api/v1/admin/faqs', async (route) => {
    faqBodies.push(route.request().postDataJSON() as Record<string, unknown>);
    await route.fulfill({ json: { revisionId: 'rev-5', revisionNumber: 5 } });
  });

  await page.goto('/admin.html');
  await expect(page.locator('#saveStatus')).toContainText('rev-2');

  await page.locator('[data-field="title"]').first().fill('Service local');
  await page.locator('[data-tab="faqs"]').click();
  await page.locator('[data-field="question"]').first().fill('Q local');
  await page.locator('[data-tab="services"]').click();
  await page.locator('#saveAllBtn').click();

  // Conflict banner mentions BOTH tabs and locks Save + Publish
  const banner = page.locator('#adminSyncBanner');
  await expect(banner).toContainText('services');
  await expect(banner).toContainText('faqs');
  await expect(page.locator('#saveAllBtn')).toBeDisabled();
  await expect(page.locator('#publishDraftBtn')).toBeDisabled();

  await page.locator('#conflictAutoMergeBtn').click();
  await expect(page.locator('#publishDraftBtn')).toBeDisabled();

  await page.locator('#saveAllBtn').click();
  await expect(page.locator('#saveStatus')).toContainText('rev-4');
  // Still dirty on faqs -> Publish MUST remain disabled
  await expect(page.locator('#publishDraftBtn')).toBeDisabled();

  await page.locator('[data-tab="faqs"]').click();
  await expect(page.locator('[data-field="question"]').first()).toHaveValue('Q local');
  await expect(page.locator('[data-field="answer"]').first()).toHaveValue('A other editor');

  await page.locator('#saveAllBtn').click();
  await expect(page.locator('#saveStatus')).toContainText('rev-5');
  await expect(page.locator('#publishDraftBtn')).toBeEnabled();

  expect(svcBodies[1].baseRevision).toBe('rev-3');
  expect((svcBodies[1].items as Array<{ title: string; badge: string }>)[0]).toMatchObject({
    title: 'Service local',
    badge: 'other badge',
  });
  expect(faqBodies[0].baseRevision).toBe('rev-4');
  expect((faqBodies[0].items as Array<{ question: string; answer: string }>)[0]).toMatchObject({
    question: 'Q local',
    answer: 'A other editor',
  });

  // Untouched Projects tab refreshed cleanly
  await page.locator('[data-tab="projects"]').click();
  await expect(page.locator('[data-field="title"]').first()).toHaveValue('Project server');
});

test('R3-03 / T03 & R3-02 / T02: rejects incomplete archive, uploads & checkpoints photos on retry', async ({ page }) => {
  await mockAuth(page);
  let importedContent: Record<string, unknown> | null = null;
  let siteCalls = 0;

  await page.route('**/api/v1/admin/site', async (route) => {
    siteCalls += 1;
    await route.fulfill({
      json: importedContent
        ? wrapAdminSite('rev-3', 3, 'rev-2', importedContent)
        : wrapAdminSite('rev-2', 2, 'rev-2', makeSiteContent()),
    });
  });

  const mediaCreates: string[] = [];
  const finalizes: string[] = [];
  let projPutAttempts = 0;
  let importCalls = 0;
  let capturedImportBody: Record<string, unknown> | null = null;

  await page.route('**/api/v1/admin/media', async (route) => {
    const body = route.request().postDataJSON() as { ownerType: string };
    mediaCreates.push(body.ownerType);
    const id = body.ownerType === 'team' ? 'med-team-1' : 'med-proj-1';
    await route.fulfill({
      json: {
        mediaId: id,
        status: 'PENDING',
        visibility: 'PUBLIC',
        uploadTarget: {
          url: `https://upload.e2e.test/${body.ownerType}`,
          method: 'PUT',
          headers: { 'Content-Type': 'image/png' },
          expiresAt: '2027-01-02T00:00:00.000Z',
        },
      },
    });
  });

  await page.route('https://upload.e2e.test/team', async (route) => {
    await route.fulfill({ status: 200, body: '' });
  });

  await page.route('https://upload.e2e.test/projects', async (route) => {
    projPutAttempts += 1;
    if (projPutAttempts === 1) {
      await route.fulfill({ status: 500, body: 'simulated failure' });
      return;
    }
    await route.fulfill({ status: 200, body: '' });
  });

  await page.route('**/api/v1/admin/media/*/finalize', async (route) => {
    const isTeam = route.request().url().includes('med-team-1');
    const id = isTeam ? 'med-team-1' : 'med-proj-1';
    finalizes.push(id);
    await route.fulfill({
      json: {
        mediaId: id,
        status: 'READY',
        visibility: 'PUBLIC',
        mimeType: 'image/png',
        width: 1,
        height: 1,
        sizeBytes: TINY_PNG.length,
        url: isTeam ? 'https://cdn.e2e.test/team-1.png' : 'https://cdn.e2e.test/proj-1.png',
      },
    });
  });

  await page.route('**/api/v1/admin/revisions/import', async (route) => {
    importCalls += 1;
    capturedImportBody = route.request().postDataJSON() as Record<string, unknown>;
    importedContent = capturedImportBody.content as Record<string, unknown>;
    await route.fulfill({ status: 201, json: { revisionId: 'rev-3', revisionNumber: 3, status: 'DRAFT' } });
  });

  await page.goto('/admin.html');
  await expect(page.locator('#saveStatus')).toContainText('rev-2');

  // T03: Missing declared photo -> zero writes, confirm button absent
  const base = makeSiteContent();
  const badArchive = {
    schemaVersion: 2,
    status: 'complete',
    counts: makeArchiveCounts(base, 1),
    content: base,
    photos: [],
  };
  await page.locator('#importJsonInput').setInputFiles({
    name: 'bad-missing-photo.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(badArchive)),
  });
  await expect(page.locator('#adminSyncBanner')).toContainText('expected 1');
  await expect(page.locator('#adminSyncBanner')).toContainText('found 0');
  await expect(page.locator('#confirmImportDraftBtn')).toHaveCount(0);
  expect(mediaCreates).toHaveLength(0);
  expect(importCalls).toBe(0);

  // T02: Valid archive with 2 PNGs, 2nd upload fails first, retry reuses 1st checkpoint
  const updated = makeSiteContent({
    services: [{ ...(base.services as Array<Record<string, unknown>>)[0], title: 'Restored Edit Two' }],
  });
  const goodArchive = {
    schemaVersion: 2,
    status: 'complete',
    counts: makeArchiveCounts(updated, 2),
    content: updated,
    photos: [
      { key: 'id:team-1', ownerCollection: 'team', mimeType: 'image/png', sizeBytes: TINY_PNG.length, sha256: TINY_PNG_SHA, dataBase64: TINY_PNG.toString('base64') },
      { key: 'project:proj-1', ownerCollection: 'projects', mimeType: 'image/png', sizeBytes: TINY_PNG.length, sha256: TINY_PNG_SHA, dataBase64: TINY_PNG.toString('base64') },
    ],
  };
  await page.locator('#importJsonInput').setInputFiles({
    name: 'good-v2-archive.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(goodArchive)),
  });
  await expect(page.locator('#adminSyncBanner')).toContainText('2 embedded photo(s)');
  await page.locator('#confirmImportDraftBtn').click();

  await expect(page.locator('#adminSyncBanner')).toContainText('1/2 finalized photo(s) saved for safe retry');
  expect(importCalls).toBe(0);
  expect(finalizes).toEqual(['med-team-1']);

  // Retry succeeds without re-uploading team-1
  await page.locator('#confirmImportDraftBtn').click();
  await expect(page.locator('#saveStatus')).toContainText('rev-3');
  expect(siteCalls).toBe(2);
  expect(mediaCreates.filter((t) => t === 'team')).toHaveLength(1);
  expect(importCalls).toBe(1);
  expect(capturedImportBody?.baseRevision).toBe('rev-2');
  const impContent = capturedImportBody?.content as ReturnType<typeof makeSiteContent>;
  expect((impContent.services as Array<{ title: string }>)[0].title).toBe('Restored Edit Two');
  expect((impContent.team as Array<{ mediaId: string; photoUrl: string }>)[0]).toMatchObject({
    mediaId: 'med-team-1',
    photoUrl: 'https://cdn.e2e.test/team-1.png',
  });
  expect((impContent.projects as Array<{ mediaId: string; imageUrl: string }>)[0]).toMatchObject({
    mediaId: 'med-proj-1',
    imageUrl: 'https://cdn.e2e.test/proj-1.png',
  });
});

test('R3-04 / T04: directory 503 outage preserves lead owner; Retry enables reassign & removal', async ({ page }) => {
  await mockAuth(page);
  await page.route('**/api/v1/admin/site', async (route) => {
    await route.fulfill({ json: wrapAdminSite('rev-1', 1, 'rev-1', makeSiteContent()) });
  });
  await page.route('**/api/v1/admin/leads/metrics', async (route) => {
    await route.fulfill({ json: { cohortTotal: 1, wonCount: 0, lostCount: 0, openCount: 1, conversionRate: 0, avgFirstResponseMinutes: null } });
  });

  const leadState = {
    id: 'lead-1',
    reference: 'DE-1001',
    version: 2,
    name: 'Acme Lead',
    contactMethod: 'EMAIL',
    contactValue: 'acme@example.com',
    serviceId: null,
    company: 'Acme',
    budgetRange: null,
    targetDate: null,
    referenceUrl: null,
    brief: 'Need a website',
    source: 'website',
    stage: 'CONTACTED',
    lostReason: null,
    ownerUserId: 'sales1' as string | null,
    nextAction: 'Initial action',
    nextFollowUpAt: null,
    firstHumanReplyAt: null,
    meetingAt: null,
    meetingTimezone: null,
    convertedClientOrgId: null,
    convertedProjectBriefId: null,
    createdAt: '2027-01-01T00:00:00.000Z',
  };

  await page.route('**/api/v1/admin/leads?*', async (route) => {
    await route.fulfill({ json: { leads: [leadState], nextCursor: null } });
  });
  await page.route('**/api/v1/admin/leads/lead-1', async (route) => {
    if (route.request().method() === 'GET') {
      await route.fulfill({ json: { lead: leadState, notes: [], followUps: [], events: [] } });
      return;
    }
    const body = route.request().postDataJSON() as Record<string, unknown>;
    patchBodies.push(body);
    leadState.version += 1;
    leadState.nextAction = String(body.nextAction ?? '');
    if ('ownerUserId' in body) leadState.ownerUserId = body.ownerUserId as string | null;
    await route.fulfill({ json: { lead: leadState } });
  });

  let assigneeCalls = 0;
  const patchBodies: Array<Record<string, unknown>> = [];
  await page.route('**/api/v1/admin/leads/assignees', async (route) => {
    assigneeCalls += 1;
    if (assigneeCalls === 1) {
      await route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: 'Directory down' } } });
      return;
    }
    await route.fulfill({
      json: {
        assignees: [
          { id: 'sales1', displayName: 'Sales One', roles: ['sales'] },
          { id: 'sales2', displayName: 'Sales Two', roles: ['sales'] },
        ],
      },
    });
  });

  await page.goto('/admin.html');
  await page.locator('#salesInboxTabBtn').click();
  await page.getByText('DE-1001').click();

  const ownerSel = page.locator('#leadOwnerSelect');
  await expect(ownerSel).toBeDisabled();
  await expect(ownerSel).toHaveValue('sales1');
  await expect(page.locator('#retryAssigneesBtn')).toBeVisible();

  await page.locator('input[name="nextAction"]').fill('Follow up Friday');
  await page.getByRole('button', { name: 'Save Update' }).click();
  await expect(page.locator('#leadsDetailPanel')).toContainText('v3');
  expect('ownerUserId' in patchBodies[0]).toBe(false);
  expect(leadState.ownerUserId).toBe('sales1');

  await page.locator('input[name="nextAction"]').fill('Draft note before retry');
  await page.locator('#retryAssigneesBtn').click();
  await expect(ownerSel).toBeEnabled();
  await expect(ownerSel).toHaveValue('sales1');
  await expect(page.locator('input[name="nextAction"]')).toHaveValue('Draft note before retry');

  await ownerSel.selectOption('sales2');
  await page.getByRole('button', { name: 'Save Update' }).click();
  await expect(page.locator('#leadsDetailPanel')).toContainText('v4');
  expect(patchBodies[1].ownerUserId).toBe('sales2');

  await ownerSel.selectOption('');
  await page.getByRole('button', { name: 'Save Update' }).click();
  await expect(page.locator('#leadsDetailPanel')).toContainText('v5');
  expect('ownerUserId' in patchBodies[2]).toBe(true);
  expect(patchBodies[2].ownerUserId).toBeNull();
});

test('T06: public site honors empty published services & second-session publish; mobile CRM stays usable', async ({ browser }) => {
  // Visitor context: published empty services renders zero cards (no fallback defaults!)
  const visitorCtx = await browser.newContext();
  const visitorPage = await visitorCtx.newPage();
  let publishedTitle: string | null = null;

  await visitorPage.route('**/api/v1/site**', async (route) => {
    const content = makeSiteContent({
      services: publishedTitle
        ? [{ id: 's-pub', number: '01', badge: 'LIVE', title: publishedTitle, tagline: '', metrics: '', telemetry: '', description: '', capabilities: [] }]
        : [],
    });
    await route.fulfill({ json: content });
  });

  await visitorPage.goto('/services.html');
  await expect(visitorPage.locator('.service-card')).toHaveCount(0);
  await expect(visitorPage.locator('[data-service-tab="all"]')).toContainText('(00)');

  // Second session publishes a new revision -> visitor sees it only after reload
  publishedTitle = 'Published Rev 2 Service';
  await visitorPage.reload();
  await expect(visitorPage.locator('.service-card')).toHaveCount(1);
  await expect(visitorPage.locator('.service-card').first()).toContainText('Published Rev 2 Service');
  await visitorCtx.close();

  // Mobile narrow-screen CRM check (390x844)
  const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const mobilePage = await mobileCtx.newPage();
  await mockAuth(mobilePage);
  await mobilePage.route('**/api/v1/admin/site', async (route) => {
    await route.fulfill({ json: wrapAdminSite('rev-1', 1, 'rev-1', makeSiteContent()) });
  });
  await mobilePage.route('**/api/v1/admin/leads/metrics', async (route) => {
    await route.fulfill({ json: { cohortTotal: 1, wonCount: 0, lostCount: 0, openCount: 1, conversionRate: 0, avgFirstResponseMinutes: null } });
  });
  await mobilePage.route('**/api/v1/admin/leads/assignees', async (route) => {
    await route.fulfill({ json: { assignees: [{ id: 'sales1', displayName: 'Sales One', roles: ['sales'] }] } });
  });
  const mLead = {
    id: 'lead-m1', reference: 'DE-MOB1', version: 1, name: 'Mobile Lead', contactMethod: 'EMAIL',
    contactValue: 'mob@example.com', serviceId: null, company: 'MobCo', budgetRange: null, targetDate: null,
    referenceUrl: null, brief: 'Mobile check', source: 'website', stage: 'NEW', lostReason: null,
    ownerUserId: 'sales1', nextAction: '', nextFollowUpAt: null, firstHumanReplyAt: null, meetingAt: null,
    meetingTimezone: null, convertedClientOrgId: null, convertedProjectBriefId: null, createdAt: '2027-01-01T00:00:00.000Z',
  };
  await mobilePage.route('**/api/v1/admin/leads?*', async (route) => {
    await route.fulfill({ json: { leads: [mLead], nextCursor: null } });
  });
  await mobilePage.route('**/api/v1/admin/leads/lead-m1', async (route) => {
    await route.fulfill({ json: { lead: mLead, notes: [], followUps: [], events: [] } });
  });

  await mobilePage.goto('/admin.html');
  await mobilePage.locator('#salesInboxTabBtn').click();
  await mobilePage.getByText('DE-MOB1').click();
  await expect(mobilePage.locator('#leadOwnerSelect')).toBeVisible();
  await expect(mobilePage.locator('#leadFollowUpForm')).toBeVisible();
  await expect(mobilePage.getByRole('button', { name: 'Save Update' })).toBeVisible();
  await mobileCtx.close();
});

test('R4-01 / T01: editing two tabs after import preview stops writes until fresh approval; cancel preserves edits', async ({ page }) => {
  await mockAuth(page);
  const rev1 = makeSiteContent({
    services: [{ ...(makeSiteContent().services as Array<Record<string, unknown>>)[0], title: 'Server Title' }],
    faqs: [{ ...(makeSiteContent().faqs as Array<Record<string, unknown>>)[0], question: 'Server Q' }],
  });
  let currentRev = { id: 'rev-1', num: 1, content: rev1 };

  await page.route('**/api/v1/admin/site', async (route) => {
    await route.fulfill({ json: wrapAdminSite(currentRev.id, currentRev.num, 'rev-1', currentRev.content) });
  });

  const importBodies: Array<Record<string, unknown>> = [];
  await page.route('**/api/v1/admin/revisions/import', async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    importBodies.push(body);
    currentRev = {
      id: 'rev-2',
      num: 2,
      content: body.content as ReturnType<typeof makeSiteContent>,
    };
    await route.fulfill({ status: 201, json: { revisionId: 'rev-2', revisionNumber: 2, status: 'DRAFT' } });
  });

  await page.goto('/admin.html');
  await expect(page.locator('#saveStatus')).toContainText('rev-1');

  // Preview a valid zero-photo archive while editor is CLEAN
  const archivedContent = makeSiteContent({
    services: [{ ...(rev1.services as Array<Record<string, unknown>>)[0], title: 'Archived Title' }],
  });
  const archive = {
    schemaVersion: 2,
    status: 'complete',
    counts: makeArchiveCounts(archivedContent, 0),
    content: archivedContent,
    photos: [],
  };
  await page.locator('#importJsonInput').setInputFiles({
    name: 'valid-archive.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(archive)),
  });
  await expect(page.locator('#confirmImportDraftBtn')).toBeEnabled();

  // Edit TWO tabs AFTER preview was generated!
  const svcTitle = page.locator('[data-field="title"]').first();
  await svcTitle.fill('New unsaved AFTER preview');
  await page.locator('[data-tab="faqs"]').click();
  const faqQ = page.locator('[data-field="question"]').first();
  await faqQ.fill('New FAQ AFTER preview');

  // Clicking Confirm MUST STOP before ANY write and list BOTH changed tabs!
  await page.locator('#confirmImportDraftBtn').click();
  await expect(page.locator('#adminSyncBanner')).toContainText('services');
  await expect(page.locator('#adminSyncBanner')).toContainText('faqs');
  await expect(page.locator('#confirmImportOverwriteChk')).toBeVisible();
  await expect(page.locator('#confirmImportDraftBtn')).toBeDisabled();
  expect(importBodies).toHaveLength(0);

  // Cancel MUST preserve BOTH edits untouched!
  await page.locator('#cancelImportDraftBtn').click();
  await expect(faqQ).toHaveValue('New FAQ AFTER preview');
  await page.locator('[data-tab="services"]').click();
  await expect(svcTitle).toHaveValue('New unsaved AFTER preview');
  expect(importBodies).toHaveLength(0);

  // Re-open archive -> overwrite checkbox required -> explicitly approve -> creates JUST 1 draft!
  await page.locator('#importJsonInput').setInputFiles({
    name: 'valid-archive.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(archive)),
  });
  await expect(page.locator('#confirmImportDraftBtn')).toBeDisabled();
  await page.locator('#confirmImportOverwriteChk').check();
  await expect(page.locator('#confirmImportDraftBtn')).toBeEnabled();
  await page.locator('#confirmImportDraftBtn').click();
  await expect(page.locator('#saveStatus')).toContainText('rev-2');
  await expect(svcTitle).toHaveValue('Archived Title');
  expect(importBodies).toHaveLength(1);
  expect(importBodies[0].baseRevision).toBe('rev-1');
});

test('R4-02 / T02: reset saves a recoverable draft revision, keeps published site unchanged, and preserves state on failure/409', async ({ browser }) => {
  const ctx1 = await browser.newContext();
  const page = await ctx1.newPage();
  await mockAuth(page);

  let serverDraft = {
    id: 'rev-1',
    num: 1,
    activeId: 'rev-1',
    content: makeSiteContent({
      services: [{ ...(makeSiteContent().services as Array<Record<string, unknown>>)[0], title: 'Server Title' }],
    }),
  };
  let nextMode: 'ok' | '409' = '409';
  const importBodies: Array<Record<string, unknown>> = [];

  const bindRoutes = async (target: Page) => {
    await target.route('**/api/v1/admin/site', async (route) => {
      await route.fulfill({
        json: wrapAdminSite(serverDraft.id, serverDraft.num, serverDraft.activeId, serverDraft.content),
      });
    });
    await target.route('**/api/v1/admin/revisions/import', async (route) => {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      importBodies.push(body);
      if (nextMode === '409') {
        await route.fulfill({ status: 409, json: { error: { code: 'CONFLICT', message: 'Draft changed' } } });
        return;
      }
      serverDraft = {
        id: 'rev-2',
        num: 2,
        activeId: 'rev-1', // Published pointer MUST stay rev-1!
        content: body.content as ReturnType<typeof makeSiteContent>,
      };
      await route.fulfill({ status: 201, json: { revisionId: 'rev-2', revisionNumber: 2, status: 'DRAFT' } });
    });
  };
  await bindRoutes(page);

  await page.goto('/admin.html');
  await expect(page.locator('#saveStatus')).toContainText('rev-1');
  const titleInput = page.locator('[data-field="title"]').first();
  await expect(titleInput).toHaveValue('Server Title');

  // Preview reset -> cancel leaves server & local state untouched
  await page.locator('#resetBtn').click();
  await expect(page.locator('#adminSyncBanner')).toContainText('Publishing is separate');
  await page.locator('#cancelResetDraftBtn').click();
  await expect(titleInput).toHaveValue('Server Title');
  expect(importBodies).toHaveLength(0);

  // 409 conflict preserves previous state ("Server Title")
  await page.locator('#resetBtn').click();
  await page.locator('#confirmResetDraftBtn').click();
  await expect(page.locator('#adminSyncBanner')).toContainText('Draft changed');
  await expect(titleInput).toHaveValue('Server Title');
  expect(importBodies).toHaveLength(1);

  // Successful reset creates DRAFT rev-2 leaving activeRevisionId === rev-1
  nextMode = 'ok';
  await page.locator('#resetBtn').click();
  await page.locator('#confirmResetDraftBtn').click();
  await expect(page.locator('#saveStatus')).toContainText('rev-2');
  await expect(titleInput).not.toHaveValue('Server Title');
  const expectedDefaultTitle = await titleInput.inputValue();
  expect(importBodies).toHaveLength(2);
  expect(importBodies[1].baseRevision).toBe('rev-1');
  expect(String(importBodies[1].changeSummary)).toMatch(/reset/i);
  expect(serverDraft.activeId).toBe('rev-1');

  // Second editor session sees the SAME reset default draft from server!
  const ctx2 = await browser.newContext();
  const page2 = await ctx2.newPage();
  await mockAuth(page2);
  await bindRoutes(page2);
  await page2.goto('/admin.html');
  await expect(page2.locator('#saveStatus')).toContainText('rev-2');
  await expect(page2.locator('[data-field="title"]').first()).toHaveValue(expectedDefaultTitle);

  await ctx1.close();
  await ctx2.close();
});

test('R5-01: reset blocks Publish on mismatched title (same count) and on null -> non-null activeRevisionId change', async ({ page }) => {
  await mockAuth(page);

  let mode: 'mismatched_title' | 'null_pointer_changed' = 'mismatched_title';
  let serverDraft = {
    id: 'rev-1',
    num: 1,
    activeId: 'rev-1' as string | null,
    content: makeSiteContent({
      services: [{ ...(makeSiteContent().services as Array<Record<string, unknown>>)[0], title: 'MARKETING SYSTEMS' }],
    }),
  };
  let publishCalled = 0;

  await page.route('**/api/v1/admin/site', async (route) => {
    await route.fulfill({
      json: wrapAdminSite(serverDraft.id, serverDraft.num, serverDraft.activeId, serverDraft.content),
    });
  });
  await page.route('**/api/v1/admin/revisions/*/publish', async (route) => {
    publishCalled += 1;
    await route.fulfill({ status: 200, json: { ok: true } });
  });
  await page.route('**/api/v1/admin/revisions/import', async (route) => {
    const body = route.request().postDataJSON() as { content: ReturnType<typeof makeSiteContent> };
    if (mode === 'mismatched_title') {
      const services = structuredClone(body.content.services as Array<Record<string, unknown>>);
      services[0].title = 'Mismatched title';
      serverDraft = {
        id: 'rev-3',
        num: 3,
        activeId: 'rev-1',
        content: { ...body.content, services },
      };
      await route.fulfill({ status: 201, json: { revisionId: 'rev-3', revisionNumber: 3, status: 'DRAFT' } });
      return;
    }
    // null_pointer_changed: content matches, but activeRevisionId jumped from null -> rev-unexpected!
    serverDraft = {
      id: 'rev-4',
      num: 4,
      activeId: 'rev-unexpected',
      content: body.content,
    };
    await route.fulfill({ status: 201, json: { revisionId: 'rev-4', revisionNumber: 4, status: 'DRAFT' } });
  });

  // Case 1: Same item count, mismatched field value ("Mismatched title")
  await page.goto('/admin.html');
  await expect(page.locator('#saveStatus')).toContainText('rev-1');
  await page.locator('#resetBtn').click();
  await page.locator('#confirmResetDraftBtn').click();
  await expect(page.locator('#adminSyncBanner')).toContainText(/Unverified reset/i);
  await expect(page.locator('#saveStatus')).not.toContainText('Draft reset');
  await expect(page.locator('#publishDraftBtn')).toBeDisabled();
  expect(publishCalled).toBe(0);

  // Case 2: Initially null published pointer becomes non-null
  mode = 'null_pointer_changed';
  serverDraft = {
    id: 'rev-2',
    num: 2,
    activeId: null,
    content: makeSiteContent({
      services: [{ ...(makeSiteContent().services as Array<Record<string, unknown>>)[0], title: 'Before Reset' }],
    }),
  };
  await page.goto('/admin.html');
  await expect(page.locator('#saveStatus')).toContainText('rev-2');
  await page.locator('#resetBtn').click();
  await page.locator('#confirmResetDraftBtn').click();
  await expect(page.locator('#adminSyncBanner')).toContainText(/Unverified reset/i);
  await expect(page.locator('#saveStatus')).not.toContainText('Draft reset');
  await expect(page.locator('#publishDraftBtn')).toBeDisabled();
  expect(publishCalled).toBe(0);
});
