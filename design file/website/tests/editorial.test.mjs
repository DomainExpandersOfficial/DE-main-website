import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import {
  parseAndValidateImportArchive,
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

test('NEW-01 (behavioral): v2 archive restores nested content + checksums, rejects corrupt/incomplete/unknown versions', async () => {
  const current = baseContent('OLD');
  const photoBytes = Buffer.from('fake-png-bytes-for-checksum');
  const sha256 = crypto.createHash('sha256').update(photoBytes).digest('hex');

  const validV2 = {
    schemaVersion: 2,
    status: 'complete',
    content: baseContent('Edit Two'),
    photos: [
      {
        key: 'id:team-1',
        ownerCollection: 'team',
        mimeType: 'image/png',
        sizeBytes: photoBytes.length,
        sha256,
        dataBase64: photoBytes.toString('base64'),
      },
    ],
  };

  // Valid v2 restores Edit Two (NOT defaults!)
  const ok = await parseAndValidateImportArchive(JSON.stringify(validV2), current);
  assert.equal(ok.ok, true);
  assert.equal(ok.format, 'v2');
  assert.equal(ok.content.services[0].title, 'Edit Two');
  assert.equal(ok.photos.length, 1);
  assert.deepEqual(ok.diff.changedIds, ['services:s1']);

  // Corrupt 1 byte -> SHA-256 mismatch rejected!
  const corruptBytes = Buffer.from('Xake-png-bytes-for-checksum');
  const corruptV2 = structuredClone(validV2);
  corruptV2.photos[0].dataBase64 = corruptBytes.toString('base64');
  const badSha = await parseAndValidateImportArchive(JSON.stringify(corruptV2), current);
  assert.equal(badSha.ok, false);
  assert.match(badSha.details[0], /SHA-256/i);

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
