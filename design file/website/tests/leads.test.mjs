import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildLeadPatchPayload,
  describeOwnerState,
  resolveAssigneeSelectOptions,
} from '../src/utils/leadOwnership.ts';

const STAFF = [
  { id: 'sales1', displayName: 'Sales One', roles: ['sales'] },
  { id: 'sales2', displayName: 'Sales Two', roles: ['sales'] },
];

test('R3-04 / T04 (behavioral): omits ownerUserId when directory is failed, loading, or empty', () => {
  for (const directoryState of ['failed', 'loading', 'empty']) {
    const payload = buildLeadPatchPayload({
      expectedVersion: 3,
      stage: 'CONTACTED',
      nextAction: 'Call tomorrow',
      lostReason: '',
      originalOwnerId: 'sales1',
      selectedOwnerId: null, // simulates empty/disabled select value
      ownerChanged: false,
      directoryState,
    });
    assert.equal('ownerUserId' in payload, false, `must omit ownerUserId when directory=${directoryState}`);
    assert.equal(payload.nextAction, 'Call tomorrow');
    assert.equal(payload.expectedVersion, 3);
  }
});

test('R3-04 / T04 (behavioral): omits ownerUserId when user made no explicit change or returned to original owner', () => {
  const unchanged = buildLeadPatchPayload({
    expectedVersion: 2,
    stage: 'NEW',
    nextAction: 'Review brief',
    lostReason: '',
    originalOwnerId: 'sales1',
    selectedOwnerId: 'sales1',
    ownerChanged: false,
    directoryState: 'ready',
  });
  assert.equal('ownerUserId' in unchanged, false);

  // Even if ownerChanged were accidentally true with same ID, never send redundant ownerUserId
  const returned = buildLeadPatchPayload({
    expectedVersion: 2,
    stage: 'NEW',
    nextAction: 'Review brief',
    lostReason: '',
    originalOwnerId: 'sales1',
    selectedOwnerId: 'sales1',
    ownerChanged: true,
    directoryState: 'ready',
  });
  assert.equal('ownerUserId' in returned, false);
});

test('R3-04 / T04 (behavioral): includes ownerUserId ONLY for deliberate reassignment or permitted removal when directory is ready', () => {
  const reassign = buildLeadPatchPayload({
    expectedVersion: 4,
    stage: 'CONTACTED',
    nextAction: 'Hand off',
    lostReason: '',
    originalOwnerId: 'sales1',
    selectedOwnerId: 'sales2',
    ownerChanged: true,
    directoryState: 'ready',
  });
  assert.equal(reassign.ownerUserId, 'sales2');

  const remove = buildLeadPatchPayload({
    expectedVersion: 4,
    stage: 'CONTACTED',
    nextAction: 'Return to queue',
    lostReason: '',
    originalOwnerId: 'sales1',
    selectedOwnerId: null,
    ownerChanged: true,
    directoryState: 'ready',
  });
  assert.equal(remove.ownerUserId, null);
  assert.equal('ownerUserId' in remove, true);

  // Directory failure blocks even stale ownerChanged flag from mutating ownership!
  const blockedOnOutage = buildLeadPatchPayload({
    expectedVersion: 4,
    stage: 'CONTACTED',
    nextAction: 'Update',
    lostReason: '',
    originalOwnerId: 'sales1',
    selectedOwnerId: null,
    ownerChanged: true,
    directoryState: 'failed',
  });
  assert.equal('ownerUserId' in blockedOnOutage, false);
});

test('R3-04 / 3A & 3D (behavioral): preserves original owner option on outage or stale/inactive assignment', () => {
  const outage = resolveAssigneeSelectOptions({
    assignees: [],
    directoryState: 'failed',
    isManager: true,
    currentUserId: 'mgr1',
    selectedOwnerId: 'sales1',
  });
  assert.equal(outage.disabled, true);
  assert.equal(outage.preservedCurrentOwner, true);
  assert.equal(outage.options[0].value, 'sales1');
  assert.match(outage.options[0].label, /assigned|current/i);
  assert.match(describeOwnerState('failed', 'sales1', false), /unavailable|retry/i);

  const stale = resolveAssigneeSelectOptions({
    assignees: STAFF,
    directoryState: 'ready',
    isManager: true,
    currentUserId: 'mgr1',
    selectedOwnerId: 'former-staff-9',
  });
  assert.equal(stale.disabled, false);
  assert.equal(stale.preservedCurrentOwner, true);
  assert.equal(stale.staleOwner, true);
  assert.ok(stale.options.some((o) => o.value === 'former-staff-9' && /no longer selectable/i.test(o.label)));
  assert.ok(stale.options.some((o) => o.value === 'sales1'));
});
