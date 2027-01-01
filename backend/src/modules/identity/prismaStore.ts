import type { PrismaClient } from '@prisma/client';
import type { RoleKey } from './roles.js';
import type {
  AuditEventInput,
  AuditEventRecord,
  AuthUser,
  IdentityStore,
  InvitationRecord,
  SessionRecord,
  UserStatus,
} from './types.js';

function mapUser(row: {
  id: string;
  authProviderSub: string;
  email: string;
  displayName: string;
  status: UserStatus;
  mfaEnabled: boolean;
  sessionVersion: number;
  roles: { role: { key: string } }[];
}): AuthUser {
  return {
    id: row.id,
    authProviderSub: row.authProviderSub,
    email: row.email,
    displayName: row.displayName,
    status: row.status,
    mfaEnabled: row.mfaEnabled,
    sessionVersion: row.sessionVersion,
    roles: row.roles.map((r) => r.role.key as RoleKey),
    // Wired to client_memberships and project_assignments tables in Phase 5.
    orgIds: [],
    assignedProjectIds: [],
  };
}

const userInclude = {
  roles: { include: { role: { select: { key: true } } } },
} as const;

export function createPrismaIdentityStore(prisma: PrismaClient): IdentityStore {
  return {
    async findUserBySub(sub: string): Promise<AuthUser | null> {
      const row = await prisma.user.findUnique({ where: { authProviderSub: sub }, include: userInclude });
      return row ? mapUser(row) : null;
    },

    async findUserByEmail(email: string): Promise<AuthUser | null> {
      const row = await prisma.user.findUnique({ where: { email: email.trim().toLowerCase() }, include: userInclude });
      return row ? mapUser(row) : null;
    },

    async findUserById(id: string): Promise<AuthUser | null> {
      const row = await prisma.user.findUnique({ where: { id }, include: userInclude });
      return row ? mapUser(row) : null;
    },

    async listUsers(): Promise<AuthUser[]> {
      const rows = await prisma.user.findMany({
        include: userInclude,
        orderBy: { createdAt: 'asc' },
      });
      return rows.map(mapUser);
    },

    async activateInvitedUser(userId: string, sub: string, displayName?: string, mfaVerified?: boolean): Promise<AuthUser> {
      const row = await prisma.user.update({
        where: { id: userId },
        data: {
          authProviderSub: sub,
          status: 'ACTIVE',
          ...(displayName ? { displayName } : {}),
          ...(mfaVerified ? { mfaEnabled: true } : {}),
        },
        include: userInclude,
      });
      return mapUser(row);
    },

    async createSession(input): Promise<SessionRecord> {
      return prisma.session.create({
        data: {
          userId: input.userId,
          tokenHash: input.tokenHash,
          csrfTokenHash: input.csrfTokenHash,
          sessionVersion: input.sessionVersion,
          expiresAt: input.expiresAt,
          userAgent: input.userAgent,
        },
      });
    },

    async findSessionByTokenHash(tokenHash: string) {
      const row = await prisma.session.findUnique({
        where: { tokenHash },
        include: { user: { include: userInclude } },
      });
      if (!row) return null;
      return {
        session: {
          id: row.id,
          userId: row.userId,
          tokenHash: row.tokenHash,
          csrfTokenHash: row.csrfTokenHash,
          sessionVersion: row.sessionVersion,
          expiresAt: row.expiresAt,
          revokedAt: row.revokedAt,
          userAgent: row.userAgent,
        },
        user: mapUser(row.user),
      };
    },

    async revokeSession(sessionId: string): Promise<void> {
      await prisma.session.update({
        where: { id: sessionId },
        data: { revokedAt: new Date() },
      });
    },

    async revokeAllUserSessions(userId: string): Promise<void> {
      await prisma.$transaction([
        prisma.user.update({
          where: { id: userId },
          data: { sessionVersion: { increment: 1 } },
        }),
        prisma.session.updateMany({
          where: { userId, revokedAt: null },
          data: { revokedAt: new Date() },
        }),
      ]);
    },

    async createInvitation(input): Promise<{ invitation: InvitationRecord; user: AuthUser }> {
      return prisma.$transaction(async (tx) => {
        const normalizedEmail = input.email.trim().toLowerCase();
        const role = await tx.role.findUniqueOrThrow({ where: { key: input.roleKey } });

        const user = await tx.user.upsert({
          where: { email: normalizedEmail },
          update: {},
          create: {
            authProviderSub: `invited:${normalizedEmail}`,
            email: normalizedEmail,
            displayName: input.displayName,
            status: 'INVITED',
          },
          include: userInclude,
        });

        await tx.userRole.upsert({
          where: { userId_roleId: { userId: user.id, roleId: role.id } },
          update: {},
          create: { userId: user.id, roleId: role.id, assignedById: input.invitedById },
        });

        const inv = await tx.invitation.create({
          data: {
            email: normalizedEmail,
            roleKey: input.roleKey,
            tokenHash: input.tokenHash,
            invitedById: input.invitedById,
            expiresAt: input.expiresAt,
          },
        });

        const updatedUser = await tx.user.findUniqueOrThrow({ where: { id: user.id }, include: userInclude });
        return {
          invitation: {
            id: inv.id,
            email: inv.email,
            roleKey: inv.roleKey as RoleKey,
            expiresAt: inv.expiresAt,
            invitedById: inv.invitedById,
          },
          user: mapUser(updatedUser),
        };
      });
    },

    async updateUser(input): Promise<AuthUser | null> {
      return prisma.$transaction(async (tx) => {
        const existing = await tx.user.findUnique({ where: { id: input.userId } });
        if (!existing) return null;

        if (input.roles) {
          const roleRows = await tx.role.findMany({ where: { key: { in: input.roles } } });
          await tx.userRole.deleteMany({ where: { userId: input.userId } });
          if (roleRows.length > 0) {
            await tx.userRole.createMany({
              data: roleRows.map((r) => ({
                userId: input.userId,
                roleId: r.id,
                assignedById: input.assignedById,
              })),
            });
          }
        }

        const row = await tx.user.update({
          where: { id: input.userId },
          data: {
            ...(input.status ? { status: input.status } : {}),
            ...(input.mfaEnabled !== undefined ? { mfaEnabled: input.mfaEnabled } : {}),
            ...(input.revokeSessions ? { sessionVersion: { increment: 1 } } : {}),
          },
          include: userInclude,
        });

        if (input.revokeSessions) {
          await tx.session.updateMany({
            where: { userId: input.userId, revokedAt: null },
            data: { revokedAt: new Date() },
          });
        }

        return mapUser(row);
      });
    },

    async recordAuditEvent(event: AuditEventInput): Promise<void> {
      await prisma.auditEvent.create({
        data: {
          actorUserId: event.actorUserId ?? null,
          action: event.action,
          targetType: event.targetType,
          targetId: event.targetId ?? null,
          outcome: event.outcome,
          requestId: event.requestId ?? null,
          ...(event.metadata ? { metadataJson: event.metadata } : {}),
        },
      });
    },

    async listAuditEvents(limit: number): Promise<AuditEventRecord[]> {
      const rows = await prisma.auditEvent.findMany({
        orderBy: { createdAt: 'desc' },
        take: Math.min(Math.max(limit, 1), 200),
      });
      return rows.map((r) => ({
        id: r.id,
        actorUserId: r.actorUserId,
        action: r.action,
        targetType: r.targetType,
        targetId: r.targetId,
        outcome: r.outcome,
        requestId: r.requestId,
        metadata: r.metadataJson,
        createdAt: r.createdAt,
      }));
    },
  };
}
