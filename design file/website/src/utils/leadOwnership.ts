export type AssigneeDirectoryState = 'loading' | 'ready' | 'empty' | 'failed';

export interface AssigneeOption {
  id: string;
  displayName: string;
  roles: string[];
}

export interface SelectOptionView {
  value: string;
  label: string;
  selected: boolean;
}

export interface ResolvedAssigneeSelect {
  disabled: boolean;
  preservedCurrentOwner: boolean;
  staleOwner: boolean;
  options: SelectOptionView[];
}

/**
 * R3-04 (3A, 3D): Computes safe selector options for lead assignment.
 * - Disables selection while directory is loading, empty, or failed.
 * - Preserves an existing assigned owner with a neutral/current label so it
 *   NEVER collapses to an empty "Unassigned" option during an outage.
 * - Flags stale/inactive staff members separately so managers can deliberately replace them.
 */
export function resolveAssigneeSelectOptions(input: {
  assignees: readonly AssigneeOption[];
  directoryState: AssigneeDirectoryState;
  isManager: boolean;
  currentUserId: string;
  selectedOwnerId: string | null;
}): ResolvedAssigneeSelect {
  const { assignees, directoryState, isManager, currentUserId, selectedOwnerId } = input;

  if (directoryState !== 'ready') {
    if (selectedOwnerId) {
      const label =
        directoryState === 'loading'
          ? 'Assigned (loading directory…)'
          : directoryState === 'failed'
            ? 'Assigned (current owner preserved)'
            : 'Assigned (directory empty)';
      return {
        disabled: true,
        preservedCurrentOwner: true,
        staleOwner: false,
        options: [{ value: selectedOwnerId, label, selected: true }],
      };
    }
    return {
      disabled: true,
      preservedCurrentOwner: false,
      staleOwner: false,
      options: [{ value: '', label: 'Unassigned', selected: true }],
    };
  }

  const eligible = isManager
    ? assignees
    : assignees.filter((a) => a.id === currentUserId || a.id === selectedOwnerId);

  const hasCurrent = selectedOwnerId
    ? eligible.some((a) => a.id === selectedOwnerId)
    : true;

  const options: SelectOptionView[] = [];
  let preservedCurrentOwner = false;
  let staleOwner = false;

  if (selectedOwnerId && !hasCurrent) {
    preservedCurrentOwner = true;
    staleOwner = true;
    options.push({
      value: selectedOwnerId,
      label: 'Assigned (no longer selectable)',
      selected: true,
    });
  }

  options.push({
    value: '',
    label: 'Unassigned',
    selected: selectedOwnerId === null,
  });

  for (const a of eligible) {
    options.push({
      value: a.id,
      label: `${a.displayName} (${a.roles.join(', ')})`,
      selected: a.id === selectedOwnerId,
    });
  }

  return {
    disabled: false,
    preservedCurrentOwner,
    staleOwner,
    options,
  };
}

export function describeOwnerState(
  directoryState: AssigneeDirectoryState,
  ownerUserId: string | null,
  staleOwner: boolean
): string {
  if (directoryState === 'loading') {
    return ownerUserId
      ? 'Loading staff directory — current owner preserved.'
      : 'Loading staff directory…';
  }
  if (directoryState === 'failed') {
    return ownerUserId
      ? 'Staff directory unavailable — current owner preserved. Retry to reassign.'
      : 'Staff directory unavailable. Retry to load assignees.';
  }
  if (directoryState === 'empty') {
    return ownerUserId
      ? 'No selectable staff returned — current owner preserved.'
      : 'No selectable staff available.';
  }
  if (staleOwner) {
    return 'Current assignee is no longer selectable. Choose a replacement to reassign.';
  }
  return '';
}

/**
 * R3-04 (3B, 3C): Builds PATCH /admin/leads/{id} payload.
 * Strictly omits ownerUserId unless:
 *   1. directoryState === 'ready'
 *   2. ownerChanged === true (explicit user selection event)
 *   3. selectedOwnerId !== originalOwnerId
 */
export function buildLeadPatchPayload(input: {
  expectedVersion: number;
  stage: string;
  nextAction: string;
  lostReason: string;
  originalOwnerId: string | null;
  selectedOwnerId: string | null;
  ownerChanged: boolean;
  directoryState: AssigneeDirectoryState;
}): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    expectedVersion: input.expectedVersion,
    stage: input.stage,
    ...(input.lostReason ? { lostReason: input.lostReason } : {}),
    nextAction: input.nextAction || null,
    markFirstHumanReply: input.stage !== 'NEW',
  };

  if (
    input.directoryState === 'ready' &&
    input.ownerChanged &&
    input.selectedOwnerId !== input.originalOwnerId
  ) {
    payload.ownerUserId = input.selectedOwnerId;
  }

  return payload;
}
