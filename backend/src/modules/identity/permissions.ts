import type { RoleKey } from './roles.js';
import type { AuthUser } from './types.js';

export type Permission =
  | 'users:read'
  | 'users:invite'
  | 'users:manage'
  | 'audit:read'
  | 'cms:draft'
  | 'cms:media:upload'
  | 'cms:publish'
  | 'cms:restore'
  | 'leads:read'
  | 'leads:write'
  | 'leads:convert'
  | 'campaigns:manage'
  | 'projects:read'
  | 'projects:write'
  | 'projects:client:read'
  | 'projects:client:approve'
  | 'hr:applications:read'
  | 'hr:applications:manage'
  | 'billing:read'
  | 'billing:approve';

export const PRIVILEGED_MFA_ROLES: ReadonlySet<RoleKey> = new Set<RoleKey>([
  'owner',
  'admin',
  'finance',
]);

export const ROLE_PERMISSIONS: Readonly<Record<RoleKey, ReadonlySet<Permission>>> = {
  owner: new Set<Permission>([
    'users:read',
    'users:invite',
    'users:manage',
    'audit:read',
    'cms:draft',
    'cms:media:upload',
    'cms:publish',
    'cms:restore',
    'leads:read',
    'leads:write',
    'leads:convert',
    'campaigns:manage',
    'projects:read',
    'projects:write',
    'hr:applications:read',
    'hr:applications:manage',
    'billing:read',
    'billing:approve',
  ]),
  admin: new Set<Permission>([
    'audit:read',
    'cms:draft',
    'cms:media:upload',
    'cms:publish',
    'cms:restore',
    'leads:read',
    'projects:read',
  ]),
  editor: new Set<Permission>(['cms:draft', 'cms:media:upload']),
  sales: new Set<Permission>(['leads:read', 'leads:write', 'leads:convert']),
  marketing: new Set<Permission>(['campaigns:manage', 'leads:read']),
  developer: new Set<Permission>(['projects:read', 'projects:write']),
  hr: new Set<Permission>(['hr:applications:read', 'hr:applications:manage']),
  finance: new Set<Permission>(['billing:read', 'billing:approve']),
  client: new Set<Permission>(['projects:client:read', 'projects:client:approve']),
};

export function collectUserPermissions(roles: readonly RoleKey[]): Permission[] {
  const perms = new Set<Permission>();
  for (const role of roles) {
    const allowed = ROLE_PERMISSIONS[role];
    if (!allowed) continue;
    for (const perm of allowed) perms.add(perm);
  }
  return Array.from(perms).sort();
}

export function userRequiresMfa(user: Pick<AuthUser, 'roles'>): boolean {
  return user.roles.some((role) => PRIVILEGED_MFA_ROLES.has(role));
}

export interface AccessScope {
  ownerOrgId?: string;
  projectId?: string;
}

export interface AccessDecision {
  allowed: boolean;
  reason: 'OK' | 'USER_INACTIVE' | 'MFA_REQUIRED' | 'MISSING_PERMISSION' | 'OUT_OF_SCOPE';
}

/**
 * Deny-by-default authorization evaluator checking BOTH action permission and record scope.
 */
export function evaluateAccess(
  user: AuthUser,
  permission: Permission,
  scope?: AccessScope
): AccessDecision {
  if (user.status !== 'ACTIVE') {
    return { allowed: false, reason: 'USER_INACTIVE' };
  }

  if (userRequiresMfa(user) && !user.mfaEnabled) {
    return { allowed: false, reason: 'MFA_REQUIRED' };
  }

  const permitted = user.roles.some((role) => ROLE_PERMISSIONS[role]?.has(permission));
  if (!permitted) {
    return { allowed: false, reason: 'MISSING_PERMISSION' };
  }

  // Record-level boundary check for organization-scoped client actions.
  if (scope?.ownerOrgId && user.roles.includes('client') && !user.roles.includes('owner')) {
    if (!user.orgIds.includes(scope.ownerOrgId)) {
      return { allowed: false, reason: 'OUT_OF_SCOPE' };
    }
  }

  // Record-level boundary check for project-assigned developer actions.
  if (scope?.projectId && user.roles.includes('developer') && !user.roles.includes('owner')) {
    if (!user.assignedProjectIds.includes(scope.projectId)) {
      return { allowed: false, reason: 'OUT_OF_SCOPE' };
    }
  }

  return { allowed: true, reason: 'OK' };
}
