import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppEnv } from '../../lib/env.js';
import { AppError } from '../../lib/errors.js';
import {
  collectUserPermissions,
  evaluateAccess,
  userRequiresMfa,
  type AccessScope,
  type Permission,
} from './permissions.js';
import { ROLE_DEFINITIONS, type RoleKey } from './roles.js';
import { constantTimeEqualHex, generateOpaqueToken, hashToken } from './tokens.js';
import type { AuthUser, ExternalAuthVerifier, IdentityStore, SessionRecord } from './types.js';

declare module 'fastify' {
  interface FastifyRequest {
    authUser?: AuthUser;
    authSession?: SessionRecord;
  }
}

const ROLE_KEYS = ROLE_DEFINITIONS.map((r) => r.key) as [RoleKey, ...RoleKey[]];
const STATE_CHANGING_METHODS = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

const createSessionSchema = z.object({
  idToken: z.string().min(10, 'Identity token is required.'),
});

const loginSchema = z.object({
  email: z.string().trim().email('Enter a valid email address.').max(254),
  password: z.string().min(1, 'Password is required.').max(256),
  totpCode: z
    .string()
    .trim()
    .regex(/^[0-9]{6}$/, 'Enter the 6-digit authenticator code.')
    .optional(),
});

const mfaEnrollSchema = z.object({
  email: z.string().trim().email('Enter a valid email address.').max(254),
  password: z.string().min(1, 'Password is required.').max(256),
});

const mfaVerifySchema = z.object({
  email: z.string().trim().email('Enter a valid email address.').max(254),
  password: z.string().min(1, 'Password is required.').max(256),
  factorId: z.string().trim().min(1, 'MFA factor ID is required.').max(128),
  totpCode: z.string().trim().regex(/^[0-9]{6}$/, 'Enter the 6-digit authenticator code.'),
});

const invitationSchema = z.object({
  email: z.string().email().max(254),
  displayName: z.string().trim().min(1).max(120),
  roleKey: z.enum(ROLE_KEYS),
});

const updateUserSchema = z
  .object({
    roles: z.array(z.enum(ROLE_KEYS)).min(1).optional(),
    status: z.enum(['INVITED', 'ACTIVE', 'SUSPENDED']).optional(),
    mfaEnabled: z.boolean().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided.',
  });

export interface IdentityRoutesOptions {
  env: AppEnv;
  store: IdentityStore;
  verifier: ExternalAuthVerifier;
  fetchImpl?: typeof fetch;
}

function serializePublicUser(user: AuthUser) {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    status: user.status,
    mfaEnabled: user.mfaEnabled,
    roles: user.roles,
    permissions: collectUserPermissions(user.roles),
  };
}

export function createAuthGuards(options: Pick<IdentityRoutesOptions, 'env' | 'store'>) {
  const { env, store } = options;

  async function requireAuth(request: FastifyRequest): Promise<void> {
    const rawToken = request.cookies?.[env.SESSION_COOKIE_NAME];
    if (!rawToken) {
      throw new AppError(401, 'UNAUTHORIZED', 'Sign in is required.');
    }

    const found = await store.findSessionByTokenHash(hashToken(rawToken));
    if (!found) {
      throw new AppError(401, 'UNAUTHORIZED', 'Session is invalid or expired.');
    }

    const { session, user } = found;
    const now = Date.now();
    if (
      session.revokedAt !== null ||
      session.expiresAt.getTime() <= now ||
      session.sessionVersion !== user.sessionVersion ||
      user.status !== 'ACTIVE'
    ) {
      throw new AppError(401, 'UNAUTHORIZED', 'Session is no longer active. Please sign in again.');
    }

    if (STATE_CHANGING_METHODS.has(request.method)) {
      const origin = request.headers.origin;
      if (origin && !env.allowedOriginsList.includes(origin)) {
        await store.recordAuditEvent({
          actorUserId: user.id,
          action: 'csrf.origin_denied',
          targetType: 'route',
          targetId: request.url,
          outcome: 'DENY',
          requestId: request.id,
        });
        throw new AppError(403, 'FORBIDDEN', 'Cross-origin state-changing request denied.');
      }

      const csrfHeader = request.headers['x-csrf-token'];
      const csrfCookie = request.cookies?.[env.CSRF_COOKIE_NAME];
      if (
        typeof csrfHeader !== 'string' ||
        typeof csrfCookie !== 'string' ||
        csrfHeader !== csrfCookie ||
        !constantTimeEqualHex(hashToken(csrfHeader), session.csrfTokenHash)
      ) {
        await store.recordAuditEvent({
          actorUserId: user.id,
          action: 'csrf.token_denied',
          targetType: 'route',
          targetId: request.url,
          outcome: 'DENY',
          requestId: request.id,
        });
        throw new AppError(403, 'FORBIDDEN', 'Invalid or missing CSRF token.');
      }
    }

    request.authUser = user;
    request.authSession = session;
  }

  function requirePermission(
    permission: Permission,
    getScope?: (request: FastifyRequest) => AccessScope
  ) {
    return async (request: FastifyRequest): Promise<void> => {
      await requireAuth(request);
      const user = request.authUser!;
      const scope = getScope?.(request);
      const decision = evaluateAccess(user, permission, scope);

      if (!decision.allowed) {
        await store.recordAuditEvent({
          actorUserId: user.id,
          action: permission,
          targetType: 'route',
          targetId: request.url,
          outcome: 'DENY',
          requestId: request.id,
          metadata: { reason: decision.reason },
        });

        const msg =
          decision.reason === 'MFA_REQUIRED'
            ? 'Multi-factor authentication is required for this action.'
            : 'You do not have permission to perform this action.';
        throw new AppError(403, 'FORBIDDEN', msg);
      }
    };
  }

  return { requireAuth, requirePermission };
}

function clearAuthCookies(reply: FastifyReply, env: AppEnv): void {
  reply.clearCookie(env.SESSION_COOKIE_NAME, { path: '/' });
  reply.clearCookie(env.CSRF_COOKIE_NAME, { path: '/' });
}

export async function registerIdentityRoutes(
  app: FastifyInstance,
  options: IdentityRoutesOptions
): Promise<void> {
  const { env, store, verifier } = options;
  const fetchFn = options.fetchImpl ?? fetch;
  const { requireAuth, requirePermission } = createAuthGuards({ env, store });

  async function issueSessionForIdentity(
    identity: { sub: string; email: string; displayName?: string; mfaVerified: boolean },
    request: FastifyRequest,
    reply: FastifyReply
  ) {
    let existing = await store.findUserBySub(identity.sub);
    if (!existing && store.findUserByEmail) {
      const byEmail = await store.findUserByEmail(identity.email);
      // Link by email ONLY when the invited/seeded record is not yet bound to any external auth account.
      if (byEmail && byEmail.authProviderSub === null) {
        existing = byEmail;
      }
    }

    if (!existing || existing.status === 'SUSPENDED') {
      await store.recordAuditEvent({
        actorUserId: existing?.id ?? null,
        action: 'auth.login',
        targetType: 'user',
        targetId: existing?.id ?? null,
        outcome: 'DENY',
        requestId: request.id,
        metadata: { reason: existing ? 'SUSPENDED' : 'NOT_INVITED' },
      });
      throw new AppError(
        existing ? 403 : 401,
        existing ? 'FORBIDDEN' : 'UNAUTHORIZED',
        existing
          ? 'This account has been suspended.'
          : 'This account is not invited for Domain Expanders access.'
      );
    }

    const activeUser =
      existing.status === 'INVITED' || existing.authProviderSub === null
        ? await store.activateInvitedUser(existing.id, identity.sub, identity.displayName, identity.mfaVerified)
        : existing;

    const sessionToken = generateOpaqueToken(32);
    const csrfToken = generateOpaqueToken(24);
    const expiresAt = new Date(Date.now() + env.SESSION_TTL_HOURS * 60 * 60 * 1000);

    const session = await store.createSession({
      userId: activeUser.id,
      tokenHash: hashToken(sessionToken),
      csrfTokenHash: hashToken(csrfToken),
      sessionVersion: activeUser.sessionVersion,
      expiresAt,
      userAgent: typeof request.headers['user-agent'] === 'string'
        ? request.headers['user-agent'].slice(0, 250)
        : null,
    });

    await store.recordAuditEvent({
      actorUserId: activeUser.id,
      action: 'auth.login',
      targetType: 'session',
      targetId: session.id,
      outcome: 'SUCCESS',
      requestId: request.id,
      metadata: { mfaVerified: identity.mfaVerified },
    });

    reply.setCookie(env.SESSION_COOKIE_NAME, sessionToken, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: env.COOKIE_SECURE,
      expires: expiresAt,
    });
    reply.setCookie(env.CSRF_COOKIE_NAME, csrfToken, {
      path: '/',
      httpOnly: false,
      sameSite: 'lax',
      secure: env.COOKIE_SECURE,
      expires: expiresAt,
    });

    return reply.code(201).send({
      user: serializePublicUser(activeUser),
      expiresAt: expiresAt.toISOString(),
      csrfToken,
    });
  }

  async function authenticateSupabasePassword(email: string, password: string, request: FastifyRequest) {
    const origin = request.headers.origin;
    if (origin && !env.allowedOriginsList.includes(origin)) {
      throw new AppError(403, 'FORBIDDEN', 'Origin is not permitted.');
    }

    if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) {
      throw new AppError(503, 'SERVICE_UNAVAILABLE', 'Email/password sign-in is not configured.');
    }

    const baseUrl = env.SUPABASE_URL.replace(/\/+$/, '');
    const anonKey = env.SUPABASE_ANON_KEY;

    let tokenRes: Response;
    try {
      tokenRes = await fetchFn(`${baseUrl}/auth/v1/token?grant_type=password`, {
        method: 'POST',
        headers: {
          apikey: anonKey,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ email, password }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new AppError(503, 'SERVICE_UNAVAILABLE', 'Identity provider is temporarily unavailable.');
    }

    if (!tokenRes.ok) {
      await store.recordAuditEvent({
        action: 'auth.login',
        targetType: 'session',
        outcome: 'FAIL',
        requestId: request.id,
        metadata: { reason: 'INVALID_PASSWORD_CREDENTIALS' },
      });
      throw new AppError(401, 'UNAUTHORIZED', 'Invalid email or password.');
    }

    const tokenData = (await tokenRes.json()) as { access_token?: string };
    const accessToken = typeof tokenData.access_token === 'string' ? tokenData.access_token : '';
    if (!accessToken) {
      throw new AppError(401, 'UNAUTHORIZED', 'Identity provider returned no access token.');
    }

    const identity = await verifier.verifyToken(accessToken);
    if (!identity) {
      throw new AppError(401, 'UNAUTHORIZED', 'Unable to verify sign-in token.');
    }

    let matchedUser = await store.findUserBySub(identity.sub);
    if (!matchedUser && store.findUserByEmail) {
      const byEmail = await store.findUserByEmail(identity.email);
      if (byEmail && byEmail.authProviderSub === null) matchedUser = byEmail;
    }

    return { baseUrl, anonKey, accessToken, identity, matchedUser };
  }

  async function challengeAndVerifyTotp(args: {
    baseUrl: string;
    anonKey: string;
    accessToken: string;
    factorId: string;
    totpCode: string;
    actorUserId: string;
    requestId: string;
    auditAction: 'auth.mfa_verify' | 'auth.mfa_enrolled';
  }) {
    const challengeRes = await fetchFn(
      `${args.baseUrl}/auth/v1/factors/${encodeURIComponent(args.factorId)}/challenge`,
      {
        method: 'POST',
        headers: {
          apikey: args.anonKey,
          Authorization: `Bearer ${args.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: '{}',
        signal: AbortSignal.timeout(8_000),
      }
    ).catch(() => null);

    if (!challengeRes?.ok) {
      throw new AppError(401, 'UNAUTHORIZED', 'Unable to start MFA challenge. Please try again.');
    }
    const challengeBody = (await challengeRes.json()) as { id?: string };
    if (!challengeBody.id) {
      throw new AppError(401, 'UNAUTHORIZED', 'Invalid MFA challenge response.');
    }

    const verifyRes = await fetchFn(
      `${args.baseUrl}/auth/v1/factors/${encodeURIComponent(args.factorId)}/verify`,
      {
        method: 'POST',
        headers: {
          apikey: args.anonKey,
          Authorization: `Bearer ${args.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ challenge_id: challengeBody.id, code: args.totpCode }),
        signal: AbortSignal.timeout(8_000),
      }
    ).catch(() => null);

    if (!verifyRes?.ok) {
      await store.recordAuditEvent({
        actorUserId: args.actorUserId,
        action: args.auditAction,
        targetType: 'user',
        targetId: args.actorUserId,
        outcome: 'FAIL',
        requestId: args.requestId,
      });
      throw new AppError(401, 'UNAUTHORIZED', 'Invalid 6-digit authenticator code.');
    }

    const verifiedData = (await verifyRes.json()) as { access_token?: string };
    const nextToken =
      typeof verifiedData.access_token === 'string' && verifiedData.access_token
        ? verifiedData.access_token
        : args.accessToken;
    const upgraded = await verifier.verifyToken(nextToken);
    if (!upgraded || !upgraded.mfaVerified) {
      throw new AppError(403, 'FORBIDDEN', 'MFA verification did not upgrade session assurance to AAL2.');
    }
    return upgraded;
  }

  app.post(
    '/api/v1/auth/mfa/enroll',
    { schema: { tags: ['identity'], summary: 'Start TOTP MFA enrollment (fails closed if verified factor already exists)' } },
    async (request) => {
      const { email, password } = mfaEnrollSchema.parse(request.body);
      const { baseUrl, anonKey, accessToken, matchedUser } = await authenticateSupabasePassword(
        email,
        password,
        request
      );

      if (!matchedUser || matchedUser.status === 'SUSPENDED') {
        throw new AppError(
          matchedUser ? 403 : 401,
          matchedUser ? 'FORBIDDEN' : 'UNAUTHORIZED',
          matchedUser
            ? 'This account has been suspended.'
            : 'This account is not invited for Domain Expanders access.'
        );
      }

      const userRes = await fetchFn(`${baseUrl}/auth/v1/user`, {
        method: 'GET',
        headers: { apikey: anonKey, Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(8_000),
      }).catch(() => null);

      const userBody = userRes?.ok
        ? ((await userRes.json().catch(() => ({}))) as {
            factors?: { id?: string; factor_type?: string; status?: string }[];
          })
        : {};
      const existingFactors = Array.isArray(userBody.factors) ? userBody.factors : [];
      const hasVerifiedTotp = existingFactors.some(
        (f) => f.status === 'verified' && (!f.factor_type || f.factor_type === 'totp')
      );
      if (hasVerifiedTotp) {
        throw new AppError(
          409,
          'CONFLICT',
          'Authenticator MFA is already enrolled on this account. Sign in with your 6-digit code.'
        );
      }

      // Clean up stale unverified TOTP factors so repeated setup attempts stay tidy.
      for (const stale of existingFactors) {
        if (stale.status !== 'verified' && stale.id && (!stale.factor_type || stale.factor_type === 'totp')) {
          await fetchFn(`${baseUrl}/auth/v1/factors/${encodeURIComponent(stale.id)}`, {
            method: 'DELETE',
            headers: { apikey: anonKey, Authorization: `Bearer ${accessToken}` },
            signal: AbortSignal.timeout(8_000),
          }).catch(() => undefined);
        }
      }

      const enrollRes = await fetchFn(`${baseUrl}/auth/v1/factors`, {
        method: 'POST',
        headers: {
          apikey: anonKey,
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          factor_type: 'totp',
          friendly_name: `Domain Expanders (${matchedUser.displayName.slice(0, 32)})`,
        }),
        signal: AbortSignal.timeout(8_000),
      }).catch(() => null);

      if (!enrollRes?.ok) {
        throw new AppError(502, 'SERVICE_UNAVAILABLE', 'Unable to start MFA enrollment with identity provider.');
      }

      const enrolled = (await enrollRes.json()) as {
        id?: string;
        totp?: { qr_code?: string; secret?: string; uri?: string };
      };
      if (!enrolled.id || !enrolled.totp?.secret || !enrolled.totp?.qr_code) {
        throw new AppError(502, 'SERVICE_UNAVAILABLE', 'Identity provider returned incomplete MFA setup data.');
      }

      return {
        factorId: enrolled.id,
        qrCode: enrolled.totp.qr_code,
        secret: enrolled.totp.secret,
        uri: enrolled.totp.uri ?? '',
      };
    }
  );

  app.post(
    '/api/v1/auth/mfa/verify',
    { schema: { tags: ['identity'], summary: 'Complete TOTP MFA enrollment and upgrade account to AAL2 session' } },
    async (request, reply) => {
      const { email, password, factorId, totpCode } = mfaVerifySchema.parse(request.body);
      const { baseUrl, anonKey, accessToken, matchedUser } = await authenticateSupabasePassword(
        email,
        password,
        request
      );

      if (!matchedUser || matchedUser.status === 'SUSPENDED') {
        throw new AppError(
          matchedUser ? 403 : 401,
          matchedUser ? 'FORBIDDEN' : 'UNAUTHORIZED',
          matchedUser
            ? 'This account has been suspended.'
            : 'This account is not invited for Domain Expanders access.'
        );
      }

      const upgraded = await challengeAndVerifyTotp({
        baseUrl,
        anonKey,
        accessToken,
        factorId,
        totpCode,
        actorUserId: matchedUser.id,
        requestId: request.id,
        auditAction: 'auth.mfa_enrolled',
      });

      if (!matchedUser.mfaEnabled) {
        await store.updateUser({
          userId: matchedUser.id,
          mfaEnabled: true,
          assignedById: matchedUser.id,
          revokeSessions: false,
        });
      }

      await store.recordAuditEvent({
        actorUserId: matchedUser.id,
        action: 'auth.mfa_enrolled',
        targetType: 'user',
        targetId: matchedUser.id,
        outcome: 'SUCCESS',
        requestId: request.id,
        metadata: { mfaVerified: true },
      });

      return issueSessionForIdentity(upgraded, request, reply);
    }
  );

  app.post(
    '/api/v1/auth/login',
    { schema: { tags: ['identity'], summary: 'Sign in with email and password (plus TOTP MFA for privileged roles)' } },
    async (request, reply) => {
      const { email, password, totpCode } = loginSchema.parse(request.body);
      const auth = await authenticateSupabasePassword(email, password, request);
      const { baseUrl, anonKey, accessToken, matchedUser } = auth;
      let identity = auth.identity;

      if (matchedUser && matchedUser.status !== 'SUSPENDED' && userRequiresMfa(matchedUser) && !identity.mfaVerified) {
        // Fetch verified TOTP factors for the user using their fresh session token.
        const userRes = await fetchFn(`${baseUrl}/auth/v1/user`, {
          method: 'GET',
          headers: { apikey: anonKey, Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
          signal: AbortSignal.timeout(8_000),
        }).catch(() => null);

        const userBody = userRes?.ok
          ? ((await userRes.json().catch(() => ({}))) as {
              factors?: { id?: string; factor_type?: string; status?: string }[];
            })
          : {};
        const totpFactor = Array.isArray(userBody.factors)
          ? userBody.factors.find((f) => f.status === 'verified' && (!f.factor_type || f.factor_type === 'totp') && typeof f.id === 'string')
          : undefined;

        if (!totpFactor?.id) {
          throw new AppError(
            403,
            'FORBIDDEN',
            'This privileged role requires MFA (TOTP). Enroll MFA on your Supabase Auth account first.'
          );
        }

        if (!totpCode) {
          return reply.code(200).send({
            mfaRequired: true,
            enrolled: true,
            message: 'Enter the 6-digit code from your authenticator app to finish signing in.',
          });
        }

        identity = await challengeAndVerifyTotp({
          baseUrl,
          anonKey,
          accessToken,
          factorId: totpFactor.id,
          totpCode,
          actorUserId: matchedUser.id,
          requestId: request.id,
          auditAction: 'auth.mfa_verify',
        });

        if (!matchedUser.mfaEnabled) {
          await store.updateUser({
            userId: matchedUser.id,
            mfaEnabled: true,
            assignedById: matchedUser.id,
            revokeSessions: false,
          });
        }
      }

      return issueSessionForIdentity(identity, request, reply);
    }
  );

  app.post(
    '/api/v1/auth/session',
    { schema: { tags: ['identity'], summary: 'Exchange verified identity token for HTTP-only session cookie' } },
    async (request, reply) => {
      const origin = request.headers.origin;
      if (origin && !env.allowedOriginsList.includes(origin)) {
        throw new AppError(403, 'FORBIDDEN', 'Origin is not permitted.');
      }

      const { idToken } = createSessionSchema.parse(request.body);
      const identity = await verifier.verifyToken(idToken);
      if (!identity) {
        await store.recordAuditEvent({
          action: 'auth.login',
          targetType: 'session',
          outcome: 'FAIL',
          requestId: request.id,
          metadata: { reason: 'INVALID_IDENTITY_TOKEN' },
        });
        throw new AppError(401, 'UNAUTHORIZED', 'Invalid or expired sign-in credentials.');
      }

      return issueSessionForIdentity(identity, request, reply);
    }
  );

  app.get(
    '/api/v1/me',
    {
      preHandler: requireAuth,
      schema: { tags: ['identity'], summary: 'Get authenticated user profile, roles, and permissions' },
    },
    async (request) => ({
      user: serializePublicUser(request.authUser!),
      expiresAt: request.authSession!.expiresAt.toISOString(),
    })
  );

  app.post(
    '/api/v1/auth/logout',
    {
      preHandler: requireAuth,
      schema: { tags: ['identity'], summary: 'Sign out current session' },
    },
    async (request, reply) => {
      await store.revokeSession(request.authSession!.id);
      await store.recordAuditEvent({
        actorUserId: request.authUser!.id,
        action: 'auth.logout',
        targetType: 'session',
        targetId: request.authSession!.id,
        outcome: 'SUCCESS',
        requestId: request.id,
      });
      clearAuthCookies(reply, env);
      return reply.code(200).send({ status: 'signed_out' });
    }
  );

  app.post(
    '/api/v1/auth/logout-all',
    {
      preHandler: requireAuth,
      schema: { tags: ['identity'], summary: 'Revoke all sessions across all devices for current user' },
    },
    async (request, reply) => {
      await store.revokeAllUserSessions(request.authUser!.id);
      await store.recordAuditEvent({
        actorUserId: request.authUser!.id,
        action: 'auth.logout_all',
        targetType: 'user',
        targetId: request.authUser!.id,
        outcome: 'SUCCESS',
        requestId: request.id,
      });
      clearAuthCookies(reply, env);
      return reply.code(200).send({ status: 'all_sessions_revoked' });
    }
  );

  app.get(
    '/api/v1/admin/users',
    {
      preHandler: requirePermission('users:read'),
      schema: { tags: ['identity'], summary: 'List staff and client accounts (owner only)' },
    },
    async () => {
      const users = await store.listUsers();
      return { users: users.map(serializePublicUser) };
    }
  );

  app.post(
    '/api/v1/admin/invitations',
    {
      preHandler: requirePermission('users:invite'),
      schema: { tags: ['identity'], summary: 'Invite a new staff or client account (owner only)' },
    },
    async (request, reply) => {
      const input = invitationSchema.parse(request.body);
      const rawInviteToken = generateOpaqueToken(32);
      const expiresAt = new Date(Date.now() + env.INVITATION_TTL_HOURS * 60 * 60 * 1000);

      const { invitation, user } = await store.createInvitation({
        email: input.email,
        displayName: input.displayName,
        roleKey: input.roleKey,
        tokenHash: hashToken(rawInviteToken),
        invitedById: request.authUser!.id,
        expiresAt,
      });

      await store.recordAuditEvent({
        actorUserId: request.authUser!.id,
        action: 'user.invited',
        targetType: 'invitation',
        targetId: invitation.id,
        outcome: 'SUCCESS',
        requestId: request.id,
        metadata: { roleKey: input.roleKey },
      });

      return reply.code(201).send({
        invitation: {
          id: invitation.id,
          email: invitation.email,
          roleKey: invitation.roleKey,
          expiresAt: invitation.expiresAt.toISOString(),
        },
        user: serializePublicUser(user),
      });
    }
  );

  app.patch(
    '/api/v1/admin/users/:id',
    {
      preHandler: requirePermission('users:manage'),
      schema: { tags: ['identity'], summary: 'Update user roles, status, or MFA state (owner only)' },
    },
    async (request) => {
      const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
      const body = updateUserSchema.parse(request.body);
      if (id === request.authUser!.id && body.status === 'SUSPENDED') {
        throw new AppError(409, 'CONFLICT', 'You cannot suspend your own account.');
      }
      const existing = await store.findUserById(id);
      if (!existing) {
        throw new AppError(404, 'NOT_FOUND', 'User not found.');
      }

      const revokeSessions =
        body.status === 'SUSPENDED' ||
        (body.roles !== undefined &&
          existing.roles.some((r) => !body.roles!.includes(r)));

      const updated = await store.updateUser({
        userId: id,
        roles: body.roles,
        status: body.status,
        mfaEnabled: body.mfaEnabled,
        assignedById: request.authUser!.id,
        revokeSessions,
      });

      if (!updated) {
        throw new AppError(404, 'NOT_FOUND', 'User not found.');
      }

      await store.recordAuditEvent({
        actorUserId: request.authUser!.id,
        action: body.status === 'SUSPENDED' ? 'user.suspended' : 'user.updated',
        targetType: 'user',
        targetId: updated.id,
        outcome: 'SUCCESS',
        requestId: request.id,
        metadata: {
          roles: updated.roles,
          status: updated.status,
          revokedSessions: revokeSessions,
        },
      });

      return { user: serializePublicUser(updated) };
    }
  );

  app.get(
    '/api/v1/admin/audit-events',
    {
      preHandler: requirePermission('audit:read'),
      schema: { tags: ['identity'], summary: 'Read recent audit events (owner/admin only)' },
    },
    async (request) => {
      const query = z
        .object({ limit: z.coerce.number().int().min(1).max(200).default(50) })
        .parse(request.query);
      const events = await store.listAuditEvents(query.limit);
      return { events };
    }
  );
}
