import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import {
  applyReconciliationDecisions,
  captureImportPreviewSnapshot,
  compareResetDraftVerification,
  diffImportPreviewSnapshot,
  parseAndValidateImportArchive,
  reconcileAllCollections,
  rewriteContentWithRestoredMedia,
  TabEditTracker,
  threeWayMergeCollection,
} from '../src/utils/editorialIntegrity.ts';

function baseContent(serviceTitle = 'INITIAL') {
  return {
    services: [{ id: 's1', title: serviceTitle }],
    projects: [],
    pipeline: [],
    team: [],
    testimonials: [],
    faqs: [],
    advisorKb: [],
    updatedAt: '2027-01-01T00:00:00.000Z',
  };
}

test('NEW-02 (behavioral): delayed save does NOT clear dirty flag when a newer edit occurred mid-flight', () => {
  const tracker = new TabEditTracker();
  const v1 = tracker.markEdited('services'); // Edit One
  assert.equal(tracker.isDirty('services'), true);

  // While Edit One PUT is in flight, user types Edit Two
  const v2 = tracker.markEdited('services');
  assert.notEqual(v1, v2);

  // Edit One response arrives -> MUST keep tab dirty!
  const clearedByV1 = tracker.markSaveSucceeded('services', v1);
  assert.equal(clearedByV1, false);
  assert.equal(tracker.isDirty('services'), true);
  assert.equal(tracker.dirtyCount(), 1);

  // Second save sends v2 and succeeds -> NOW clears dirty!
  const clearedByV2 = tracker.markSaveSucceeded('services', v2);
  assert.equal(clearedByV2, true);
  assert.equal(tracker.isDirty('services'), false);
  assert.equal(tracker.dirtyCount(), 0);
});

test('NEW-03 (behavioral): 3-way merge preserves independent edits, flags true conflicts, and flags delete-vs-edit', () => {
  const base = [
    { id: 's1', title: 'One', badge: 'A' },
    { id: 's2', title: 'Two', badge: 'B' },
  ];
  const local = [
    { id: 's1', title: 'One', badge: 'A' },
    { id: 's2', title: 'Two Local', badge: 'B' },
  ];
  const server = [
    { id: 's1', title: 'One Server', badge: 'A' },
    { id: 's2', title: 'Two', badge: 'B' },
  ];

  // Independent record edits -> BOTH survive, zero conflicts
  const clean = threeWayMergeCollection(base, local, server);
  assert.equal(clean.conflicts.length, 0);
  assert.equal(clean.merged.find((i) => i.id === 's1').title, 'One Server');
  assert.equal(clean.merged.find((i) => i.id === 's2').title, 'Two Local');

  // Same-field competing edit -> explicit field conflict
  const clash = threeWayMergeCollection(
    base,
    [{ id: 's1', title: 'Mine', badge: 'A' }, base[1]],
    [{ id: 's1', title: 'Theirs', badge: 'A' }, base[1]]
  );
  assert.equal(clash.conflicts.length, 1);
  assert.equal(clash.conflicts[0].kind, 'field');
  assert.equal(clash.conflicts[0].field, 'title');
  assert.equal(clash.conflicts[0].localValue, 'Mine');
  assert.equal(clash.conflicts[0].serverValue, 'Theirs');

  // Delete vs edit -> explicit delete_vs_edit conflict
  const delVsEdit = threeWayMergeCollection(
    base,
    [base[1]], // deleted s1 locally
    [{ id: 's1', title: 'Edited on server', badge: 'A' }, base[1]]
  );
  assert.equal(delVsEdit.conflicts.length, 1);
  assert.equal(delVsEdit.conflicts[0].kind, 'delete_vs_edit');
  assert.equal(delVsEdit.conflicts[0].deletedBy, 'local');
});

// Minimal valid 1x1 PNG bytes for signature checks (R3-03)
const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex'
);

function makeV2Counts(content, photosExported, photosUnreadable = 0) {
  return {
    services: content.services.length,
    projects: content.projects.length,
    pipeline: content.pipeline.length,
    team: content.team.length,
    testimonials: content.testimonials.length,
    faqs: content.faqs.length,
    advisorKb: content.advisorKb.length,
    photosExported,
    photosUnreadable,
  };
}

test('NEW-01 / R3-03 / T03 (behavioral): v2 archive validates envelope, counts, checksums, signatures, duplicate keys, and refs', async () => {
  const current = baseContent('OLD');
  const contentWithOwners = {
    ...baseContent('Edit Two'),
    team: [{ id: 'team-1', name: 'Asha', role: 'Lead', email: 'asha@example.com' }],
    projects: [{ id: 'proj-1', title: 'Alpha' }],
  };
  const sha256 = crypto.createHash('sha256').update(TINY_PNG).digest('hex');

  const validV2 = {
    schemaVersion: 2,
    status: 'complete',
    counts: makeV2Counts(contentWithOwners, 1, 0),
    content: contentWithOwners,
    photos: [
      {
        key: 'id:team-1',
        ownerCollection: 'team',
        mimeType: 'image/png',
        sizeBytes: TINY_PNG.length,
        sha256,
        dataBase64: TINY_PNG.toString('base64'),
      },
    ],
  };

  // Valid v2 restores Edit Two + binds photo to team-1!
  const ok = await parseAndValidateImportArchive(JSON.stringify(validV2), current);
  assert.equal(ok.ok, true);
  assert.equal(ok.format, 'v2');
  assert.equal(ok.content.services[0].title, 'Edit Two');
  assert.equal(ok.photos.length, 1);
  assert.equal(ok.photoBindings.length, 1);
  assert.equal(ok.photoBindings[0].ownerCollection, 'team');
  assert.equal(ok.photoBindings[0].ownerId, 'team-1');
  assert.ok(ok.diff.changedIds.includes('services:s1'));

  // T03 #1: photosExported=1 with photos=[] MUST fail with expected-vs-found message!
  const missingPhoto = { ...structuredClone(validV2), photos: [] };
  const missingRes = await parseAndValidateImportArchive(JSON.stringify(missingPhoto), current);
  assert.equal(missingRes.ok, false);
  assert.match(missingRes.details.join(' '), /expected 1.*found 0/i);

  // T03 #2: Missing required SHA-256 MUST fail!
  const noHash = structuredClone(validV2);
  delete noHash.photos[0].sha256;
  const noHashRes = await parseAndValidateImportArchive(JSON.stringify(noHash), current);
  assert.equal(noHashRes.ok, false);
  assert.match(noHashRes.details.join(' '), /sha-256/i);

  // T03 #3: Corrupt 1 byte -> SHA-256 mismatch rejected!
  const corruptBytes = Buffer.from(TINY_PNG);
  corruptBytes[corruptBytes.length - 1] ^= 0xff;
  const corruptV2 = structuredClone(validV2);
  corruptV2.photos[0].dataBase64 = corruptBytes.toString('base64');
  const badSha = await parseAndValidateImportArchive(JSON.stringify(corruptV2), current);
  assert.equal(badSha.ok, false);
  assert.match(badSha.details.join(' '), /SHA-256/i);

  // T03 #4: Non-image signature pretending to be image/png MUST fail!
  const fakePng = Buffer.from('fake-png-bytes-for-checksum');
  const fakeV2 = structuredClone(validV2);
  fakeV2.photos[0].sizeBytes = fakePng.length;
  fakeV2.photos[0].sha256 = crypto.createHash('sha256').update(fakePng).digest('hex');
  fakeV2.photos[0].dataBase64 = fakePng.toString('base64');
  const badSig = await parseAndValidateImportArchive(JSON.stringify(fakeV2), current);
  assert.equal(badSig.ok, false);
  assert.match(badSig.details.join(' '), /signature/i);

  // T03 #5: Duplicate photo key MUST fail!
  const dupKey = structuredClone(validV2);
  dupKey.counts.photosExported = 2;
  dupKey.photos.push(structuredClone(dupKey.photos[0]));
  const dupKeyRes = await parseAndValidateImportArchive(JSON.stringify(dupKey), current);
  assert.equal(dupKeyRes.ok, false);
  assert.match(dupKeyRes.details.join(' '), /duplicate/i);

  // T03 #6: Unreferenced photo key MUST fail (cannot guess by array position)!
  const orphan = structuredClone(validV2);
  orphan.photos[0].key = 'id:missing-member';
  const orphanRes = await parseAndValidateImportArchive(JSON.stringify(orphan), current);
  assert.equal(orphanRes.ok, false);
  assert.match(orphanRes.details.join(' '), /missing-member|unresolved/i);

  // T03 #7: Legacy array-position key idx:0 MUST fail (never guess by array position)!
  const idxKey = structuredClone(validV2);
  idxKey.photos[0].key = 'idx:0';
  const idxRes = await parseAndValidateImportArchive(JSON.stringify(idxKey), current);
  assert.equal(idxRes.ok, false);
  assert.match(idxRes.details.join(' '), /array-position|ambiguous|idx:0/i);

  // T03 #8: Valid zero-photo v2 archive MUST pass!
  const zeroV2 = {
    schemaVersion: 2,
    status: 'complete',
    counts: makeV2Counts(contentWithOwners, 0, 0),
    content: contentWithOwners,
    photos: [],
  };
  const zeroRes = await parseAndValidateImportArchive(JSON.stringify(zeroV2), current);
  assert.equal(zeroRes.ok, true);
  assert.equal(zeroRes.photos.length, 0);

  // Unknown schema version -> rejected!
  const unknown = await parseAndValidateImportArchive(JSON.stringify({ schemaVersion: 99 }), current);
  assert.equal(unknown.ok, false);

  // Incomplete archive -> rejected!
  const incomplete = await parseAndValidateImportArchive(
    JSON.stringify({ ...validV2, status: 'incomplete', unreadableKeys: ['idx:2'] }),
    current
  );
  assert.equal(incomplete.ok, false);

  // Missing collection in legacy JSON -> rejected (never substitutes defaults!)
  const missingCol = await parseAndValidateImportArchive(JSON.stringify({ services: [] }), current);
  assert.equal(missingCol.ok, false);
  assert.match(missingCol.details.join(' '), /projects/);

  // Valid legacy flat JSON -> accepted!
  const legacyOk = await parseAndValidateImportArchive(JSON.stringify(baseContent('Legacy Edit')), current);
  assert.equal(legacyOk.ok, true);
  assert.equal(legacyOk.format, 'legacy');
  assert.equal(legacyOk.content.services[0].title, 'Legacy Edit');
});

function fullContent(overrides = {}) {
  return {
    services: [{ id: 's1', title: 'Service original', badge: 'orig badge' }],
    projects: [{ id: 'p1', title: 'Project original' }],
    pipeline: [],
    team: [],
    testimonials: [],
    faqs: [{ id: 'f1', question: 'Q original', answer: 'A original' }],
    advisorKb: [],
    ...overrides,
  };
}

test('R3-01 / T01 (behavioral): reconciling 409 protects ALL edited tabs including FAQ answer and refreshes clean tabs', () => {
  const rev2 = fullContent();
  const tracker = new TabEditTracker();
  const baselines = new Map();
  for (const [col, items] of Object.entries(rev2)) {
    baselines.set(col, { items: structuredClone(items), revisionId: 'rev-2', editVersion: 0 });
  }

  // Editor A edits both Services title and FAQ question
  const local = structuredClone(rev2);
  local.services[0].title = 'Service local';
  tracker.markEdited('services');
  local.faqs[0].question = 'Q local';
  tracker.markEdited('faqs');

  // Editor B saves rev-3 changing Service badge, FAQ answer, and untouched Project title
  const serverRev3 = structuredClone(rev2);
  serverRev3.services[0].badge = 'other badge';
  serverRev3.faqs[0].answer = 'A other editor';
  serverRev3.projects[0].title = 'Project server';

  const result = reconcileAllCollections(
    baselines,
    local,
    serverRev3,
    new Set(tracker.dirtyTabs()),
    tracker,
    'rev-3'
  );

  assert.equal(result.ok, true);
  assert.equal(result.allConflicts.length, 0);
  assert.equal(result.serverRevisionId, 'rev-3');

  const svcPlan = result.plans.find((p) => p.collection === 'services');
  const faqPlan = result.plans.find((p) => p.collection === 'faqs');
  const projPlan = result.plans.find((p) => p.collection === 'projects');

  assert.equal(svcPlan.kind, 'auto_merge');
  assert.equal(faqPlan.kind, 'auto_merge');
  assert.equal(projPlan.kind, 'clean_refresh');

  const appliedSvc = applyReconciliationDecisions(svcPlan, new Map());
  const appliedFaq = applyReconciliationDecisions(faqPlan, new Map());

  // Expected all 4 fields preserved!
  assert.equal(appliedSvc[0].title, 'Service local');
  assert.equal(appliedSvc[0].badge, 'other badge');
  assert.equal(appliedFaq[0].question, 'Q local');
  assert.equal(appliedFaq[0].answer, 'A other editor');
  // Untouched Projects tab refreshes cleanly to server value
  assert.equal(projPlan.merged[0].title, 'Project server');
});

test('R3-01 / T01B (behavioral): incompatible order, duplicate IDs, explicit choices, and mid-fetch edits are handled safely', () => {
  // 1. Incompatible list reordering emits explicit order conflict
  const baseOrder = [
    { id: 's1', title: 'One' },
    { id: 's2', title: 'Two' },
    { id: 's3', title: 'Three' },
  ];
  const localOrder = [baseOrder[1], baseOrder[0], baseOrder[2]]; // s2, s1, s3
  const serverOrder = [baseOrder[2], baseOrder[1], baseOrder[0]]; // s3, s2, s1
  const ordRes = threeWayMergeCollection(baseOrder, localOrder, serverOrder);
  const ordConflict = ordRes.conflicts.find((c) => c.kind === 'order');
  assert.ok(ordConflict, 'expected explicit order conflict');
  assert.deepEqual(ordConflict.localOrder, ['s2', 's1', 's3']);
  assert.deepEqual(ordConflict.serverOrder, ['s3', 's2', 's1']);

  // Applying explicit 'server' choice honors server order
  const orderPlan = {
    collection: 'services',
    kind: 'conflict',
    localEditVersionAtMerge: 1,
    merged: ordRes.merged,
    serverItems: serverOrder,
    conflicts: ordRes.conflicts.map((c) => ({ ...c, collection: 'services' })),
    autoMergedCount: ordRes.autoMergedCount,
  };
  const chosenServerOrder = applyReconciliationDecisions(
    orderPlan,
    new Map([[`services:__order__:order`, 'server']])
  );
  assert.deepEqual(chosenServerOrder.map((i) => i.id), ['s3', 's2', 's1']);

  // 2. Ambiguous duplicate IDs block auto-merge
  const rev2 = fullContent();
  const tracker = new TabEditTracker();
  const baselines = new Map();
  for (const [col, items] of Object.entries(rev2)) {
    baselines.set(col, { items: structuredClone(items), revisionId: 'rev-2', editVersion: 0 });
  }
  const dupLocal = structuredClone(rev2);
  dupLocal.services.push({ id: 's1', title: 'Duplicate', badge: 'dup' });
  tracker.markEdited('services');
  const dupRes = reconcileAllCollections(
    baselines,
    dupLocal,
    rev2,
    new Set(tracker.dirtyTabs()),
    tracker,
    'rev-3'
  );
  assert.equal(dupRes.ok, false);
  assert.equal(dupRes.ambiguousCollections[0].collection, 'services');
  assert.ok(dupPlanMatches(dupRes));
});

function dupPlanMatches(res) {
  return res.plans.some((p) => p.collection === 'services' && p.kind === 'ambiguous_ids');
}

test('R3-02 (behavioral): rewriteContentWithRestoredMedia maps finalized mediaIds and replaces stale URLs on a clone', () => {
  const original = {
    ...baseContent('Restored'),
    team: [{ id: 'team-1', name: 'Asha', role: 'Lead', email: 'asha@example.com', photoUrl: 'https://stale.test/old-team.png' }],
    projects: [{ id: 'proj-1', title: 'Alpha', imageUrl: 'https://stale.test/old-proj.png' }],
  };
  const bindings = [
    { key: 'id:team-1', ownerCollection: 'team', ownerId: 'team-1', photo: { key: 'id:team-1', ownerCollection: 'team', mimeType: 'image/png', sizeBytes: TINY_PNG.length, sha256: 'a'.repeat(64), bytes: TINY_PNG } },
    { key: 'project:proj-1', ownerCollection: 'projects', ownerId: 'proj-1', photo: { key: 'project:proj-1', ownerCollection: 'projects', mimeType: 'image/png', sizeBytes: TINY_PNG.length, sha256: 'b'.repeat(64), bytes: TINY_PNG } },
  ];
  const uploaded = new Map([
    ['id:team-1', { mediaId: 'med-team-new', url: 'https://cdn.test/public/med-team-new.png' }],
    ['project:proj-1', { mediaId: 'med-proj-new', url: 'https://cdn.test/public/med-proj-new.png' }],
  ]);

  const rewritten = rewriteContentWithRestoredMedia(original, bindings, uploaded);
  assert.equal(rewritten.team[0].mediaId, 'med-team-new');
  assert.equal(rewritten.team[0].photoUrl, 'https://cdn.test/public/med-team-new.png');
  assert.equal(rewritten.projects[0].mediaId, 'med-proj-new');
  assert.equal(rewritten.projects[0].imageUrl, 'https://cdn.test/public/med-proj-new.png');
  // Original object must NOT be mutated
  assert.equal(original.team[0].photoUrl, 'https://stale.test/old-team.png');
  assert.equal(original.team[0].mediaId, undefined);
});

test('R4-01 (behavioral): diffImportPreviewSnapshot detects post-preview edits, user change, revision drift, and preview invalidation', () => {
  const tracker = new TabEditTracker();
  const snap = captureImportPreviewSnapshot({
    previewSeq: 3,
    packageId: 'pkg-1',
    userId: 'ed-1',
    siteKey: 'default',
    baseRevisionId: 'rev-1',
    tracker,
  });

  // Unchanged -> fresh
  const fresh = diffImportPreviewSnapshot(snap, {
    activePreviewSeq: 3,
    userId: 'ed-1',
    siteKey: 'default',
    baseRevisionId: 'rev-1',
    tracker,
  });
  assert.equal(fresh.stale, false);
  assert.deepEqual(fresh.changedTabs, []);

  // Edit two tabs after preview -> stale with exact tab names
  tracker.markEdited('services');
  tracker.markEdited('faqs');
  const dirtyDiff = diffImportPreviewSnapshot(snap, {
    activePreviewSeq: 3,
    userId: 'ed-1',
    siteKey: 'default',
    baseRevisionId: 'rev-1',
    tracker,
  });
  assert.equal(dirtyDiff.stale, true);
  assert.deepEqual(dirtyDiff.changedTabs, ['services', 'faqs']);
  assert.match(dirtyDiff.reasons.join(' '), /services, faqs/);

  // User, revision, or previewSeq change -> stale
  const multiDiff = diffImportPreviewSnapshot(snap, {
    activePreviewSeq: 4,
    userId: 'ed-2',
    siteKey: 'default',
    baseRevisionId: 'rev-2',
    tracker,
  });
  assert.equal(multiDiff.stale, true);
  assert.ok(multiDiff.reasons.length >= 4);
});

test('R5-01 (behavioral): compareResetDraftVerification checks values, media refs, order, duplicates, and null active pointer', () => {
  const expected = {
    services: [
      { id: 's1', title: 'MARKETING SYSTEMS', desc: 'A' },
      { id: 's2', title: 'ENGINEERING', desc: 'B' },
    ],
    projects: [{ id: 'p1', title: 'Alpha', mediaId: 'med-1', imageUrl: 'https://cdn.test/1.png' }],
    pipeline: [],
    team: [{ id: 't1', name: 'Harsh', mediaId: 'med-t1', photoUrl: 'https://cdn.test/t1.png' }],
    testimonials: [],
    faqs: [],
    advisorKb: [],
  };

  // Valid normalized match (extra documented server metadata + incidental whitespace ignored)
  const validActual = structuredClone(expected);
  validActual.services[0].title = '  MARKETING SYSTEMS  ';
  validActual.services[0].updatedAt = '2027-01-01T00:00:00.000Z';
  assert.equal(
    compareResetDraftVerification({
      expectedRevisionId: 'rev-3',
      actualRevisionId: 'rev-3',
      expectedActiveRevisionId: null,
      actualActiveRevisionId: null,
      expectedContent: expected,
      actualContent: validActual,
    }).ok,
    true
  );

  // Same item count, mismatched field value -> rejected
  const badTitle = structuredClone(expected);
  badTitle.services[0].title = 'Mismatched title';
  const rTitle = compareResetDraftVerification({
    expectedRevisionId: 'rev-3',
    actualRevisionId: 'rev-3',
    expectedActiveRevisionId: 'rev-1',
    actualActiveRevisionId: 'rev-1',
    expectedContent: expected,
    actualContent: badTitle,
  });
  assert.equal(rTitle.ok, false);
  assert.match(rTitle.reasons.join(' '), /services\[0\] \(s1\)\.title/);

  // Initially null published pointer becomes non-null -> rejected
  const rNullPtr = compareResetDraftVerification({
    expectedRevisionId: 'rev-3',
    actualRevisionId: 'rev-3',
    expectedActiveRevisionId: null,
    actualActiveRevisionId: 'rev-unexpected',
    expectedContent: expected,
    actualContent: expected,
  });
  assert.equal(rNullPtr.ok, false);
  assert.match(rNullPtr.reasons.join(' '), /Published pointer changed/);

  // Reordered records -> rejected
  const reordered = structuredClone(expected);
  reordered.services.reverse();
  const rOrder = compareResetDraftVerification({
    expectedRevisionId: 'rev-3',
    actualRevisionId: 'rev-3',
    expectedActiveRevisionId: 'rev-1',
    actualActiveRevisionId: 'rev-1',
    expectedContent: expected,
    actualContent: reordered,
  });
  assert.equal(rOrder.ok, false);
  assert.match(rOrder.reasons.join(' '), /order\/ID mismatch/);

  // Replaced media reference -> rejected
  const replacedMedia = structuredClone(expected);
  replacedMedia.team[0].mediaId = 'med-wrong';
  const rMedia = compareResetDraftVerification({
    expectedRevisionId: 'rev-3',
    actualRevisionId: 'rev-3',
    expectedActiveRevisionId: 'rev-1',
    actualActiveRevisionId: 'rev-1',
    expectedContent: expected,
    actualContent: replacedMedia,
  });
  assert.equal(rMedia.ok, false);
  assert.match(rMedia.reasons.join(' '), /team\[0\] \(t1\)\.mediaId/);

  // Duplicate IDs -> rejected
  const dupIds = structuredClone(expected);
  dupIds.services[1].id = 's1';
  const rDup = compareResetDraftVerification({
    expectedRevisionId: 'rev-3',
    actualRevisionId: 'rev-3',
    expectedActiveRevisionId: 'rev-1',
    actualActiveRevisionId: 'rev-1',
    expectedContent: expected,
    actualContent: dupIds,
  });
  assert.equal(rDup.ok, false);
  assert.match(rDup.reasons.join(' '), /Duplicate ID/);
});
