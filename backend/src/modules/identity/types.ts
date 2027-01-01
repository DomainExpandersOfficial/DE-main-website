import type { RoleKey } from './roles.js';

export type UserStatus = 'INVITED' | 'ACTIVE' | 'SUSPENDED';
export type AuditOutcome = 'ALLOW' | 'DENY' | 'SUCCESS' | 'FAIL';

export interface AuthUser {
  id: string;
  authProviderSub: string;
  email: string;
  displayName: string;
  status: UserStatus;
  mfaEnabled: boolean;
  sessionVersion: number;
  roles: RoleKey[];
  orgIds: string[];
  assignedProjectIds: string[];
}

export interface SessionRecord {
  id: string;
  userId: string;
  tokenHash: string;
  csrfTokenHash: string;
  sessionVersion: number;
  expiresAt: Date;
  revokedAt: Date | null;
  userAgent: string | null;
}

export interface AuditEventInput {
  actorUserId?: string | null;
  action: string;
  targetType: string;
  targetId?: string | null;
  outcome: AuditOutcome;
  requestId?: string | null;
  metadata?: Record<string, string | number | boolean | null | string[]>;
}

export interface AuditEventRecord {
  id: string;
  actorUserId: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  outcome: AuditOutcome;
  requestId: string | null;
  metadata: unknown;
  createdAt: Date;
}

export interface VerifiedExternalIdentity {
  sub: string;
  email: string;
  displayName?: string;
  mfaVerified: boolean;
}

/**
 * Provider-agnostic adapter for Supabase Auth, Clerk, Auth0, or Better Auth.
 * Implementations MUST verify cryptographic signatures/claims server-side.
 */
export interface ExternalAuthVerifier {
  verifyToken(token: string): Promise<VerifiedExternalIdentity | null>;
}

export interface InvitationRecord {
  id: string;
  email: string;
  roleKey: RoleKey;
  expiresAt: Date;
  invitedById: string;
}

export interface IdentityStore {
  findUserBySub(sub: string): Promise<AuthUser | null>;
  findUserByEmail?(email: string): Promise<AuthUser | null>;
  findUserById(id: string): Promise<AuthUser | null>;
  listUsers(): Promise<AuthUser[]>;
  activateInvitedUser(userId: string, sub: string, displayName?: string, mfaVerified?: boolean): Promise<AuthUser>;
  createSession(input: {
    userId: string;
    tokenHash: string;
    csrfTokenHash: string;
    sessionVersion: number;
    expiresAt: Date;
    userAgent: string | null;
  }): Promise<SessionRecord>;
  findSessionByTokenHash(tokenHash: string): Promise<{ session: SessionRecord; user: AuthUser } | null>;
  revokeSession(sessionId: string): Promise<void>;
  revokeAllUserSessions(userId: string): Promise<void>;
  createInvitation(input: {
    email: string;
    roleKey: RoleKey;
    tokenHash: string;
    invitedById: string;
    expiresAt: Date;
    displayName: string;
  }): Promise<{ invitation: InvitationRecord; user: AuthUser }>;
  updateUser(input: {
    userId: string;
    roles?: RoleKey[];
    status?: UserStatus;
    mfaEnabled?: boolean;
    assignedById: string;
    revokeSessions: boolean;
  }): Promise<AuthUser | null>;
  recordAuditEvent(event: AuditEventInput): Promise<void>;
  listAuditEvents(limit: number): Promise<AuditEventRecord[]>;
}
