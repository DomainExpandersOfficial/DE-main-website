import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { checkDatabaseReady, disconnectPrisma, getPrismaClient, type ReadinessCheck } from './lib/db.js';
import { loadEnv, type AppEnv } from './lib/env.js';
import { AppError, formatErrorEnvelope } from './lib/errors.js';
import { buildLoggerOptions } from './lib/logger.js';
import { createPrismaContentStore } from './modules/content/prismaStore.js';
import { registerContentRoutes } from './modules/content/routes.js';
import { createSupabaseStorageAdapter } from './modules/content/supabaseStorage.js';
import type { ContentStore, MediaStorageAdapter } from './modules/content/types.js';
import { createPrismaLeadsStore } from './modules/leads/prismaStore.js';
import { registerLeadsRoutes } from './modules/leads/routes.js';
import type { LeadsStore } from './modules/leads/types.js';
import { registerHealthRoutes } from './modules/health/routes.js';
import { createPrismaIdentityStore } from './modules/identity/prismaStore.js';
import { registerIdentityRoutes } from './modules/identity/routes.js';
import { createSupabaseAuthVerifier } from './modules/identity/supabaseVerifier.js';
import type { ExternalAuthVerifier, IdentityStore } from './modules/identity/types.js';

export interface BuildAppOptions {
  env: AppEnv;
  readinessCheck?: ReadinessCheck;
  identityStore?: IdentityStore;
  authVerifier?: ExternalAuthVerifier;
  authFetchImpl?: typeof fetch;
  contentStore?: ContentStore;
  storageAdapter?: MediaStorageAdapter;
  leadsStore?: LeadsStore;
  leadRateLimitMax?: number;
}

/**
 * Fail-closed verifier used until a managed identity provider adapter
 * (Supabase Auth, Clerk, Auth0, or Better Auth) is wired in ADR-006.
 */
const failClosedVerifier: ExternalAuthVerifier = {
  async verifyToken() {
    return null;
  },
};

/**
 * Unconfigured object-store adapter that fails loudly until S3/R2 is wired (ADR-007).
 */
const unconfiguredStorage: MediaStorageAdapter = {
  async createPresignedUpload() {
    throw new AppError(503, 'SERVICE_UNAVAILABLE', 'Object storage is not configured.');
  },
  async readObjectForInspection() {
    return null;
  },
  getPublicUrl() {
    throw new AppError(503, 'SERVICE_UNAVAILABLE', 'Object storage is not configured.');
  },
  async createSignedReadUrl() {
    throw new AppError(503, 'SERVICE_UNAVAILABLE', 'Object storage is not configured.');
  },
};

export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const { env } = options;
  const readinessCheck: ReadinessCheck =
    options.readinessCheck ?? (() => checkDatabaseReady(getPrismaClient(), env.READINESS_TIMEOUT_MS));
  const identityStore: IdentityStore =
    options.identityStore ?? createPrismaIdentityStore(getPrismaClient());
  const authVerifier: ExternalAuthVerifier =
    options.authVerifier ??
    (env.SUPABASE_URL && env.SUPABASE_ANON_KEY
      ? createSupabaseAuthVerifier({
          supabaseUrl: env.SUPABASE_URL,
          supabaseAnonKey: env.SUPABASE_ANON_KEY,
        })
      : failClosedVerifier);
  const contentStore: ContentStore =
    options.contentStore ?? createPrismaContentStore(getPrismaClient());
  const storageAdapter: MediaStorageAdapter =
    options.storageAdapter ??
    (env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY
      ? createSupabaseStorageAdapter({
          supabaseUrl: env.SUPABASE_URL,
          serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY,
          publicBucket: env.SUPABASE_STORAGE_PUBLIC_BUCKET,
          privateBucket: env.SUPABASE_STORAGE_PRIVATE_BUCKET,
        })
      : unconfiguredStorage);
  const leadsStore: LeadsStore =
    options.leadsStore ?? createPrismaLeadsStore(getPrismaClient());

  const app = Fastify({
    logger: buildLoggerOptions(env),
    genReqId: (req) => {
      const incoming = req.headers['x-request-id'];
      if (typeof incoming === 'string' && /^[a-zA-Z0-9._-]{8,64}$/.test(incoming)) {
        return incoming;
      }
      return crypto.randomUUID();
    },
    trustProxy: true,
  });

  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('x-request-id', request.id);
    return payload;
  });

  await app.register(cookie);

  await app.register(cors, {
    origin: env.allowedOriginsList,
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
  });

  await app.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: {
        title: 'Domain Expanders API',
        version: '0.1.0',
        description: 'Modular monolith backend for Domain Expanders (/api/v1).',
      },
      tags: [
        { name: 'health', description: 'Liveness and readiness probes' },
        { name: 'identity', description: 'Sessions, RBAC, invitations, and audit trail' },
        { name: 'content', description: 'Shared CMS revisions, drafts, and atomic publish' },
        { name: 'media', description: 'Presigned uploads, byte inspection, and signed URLs' },
        { name: 'leads', description: 'Idempotent enquiries, sales inbox, and outbox jobs' },
      ],
    },
  });

  if (env.ENABLE_DOCS && env.NODE_ENV !== 'production') {
    await app.register(swaggerUi, {
      routePrefix: '/api/v1/docs',
    });
  }

  app.get('/api/v1/openapi.json', { schema: { hide: true } }, async () => app.swagger());

  await registerHealthRoutes(app, { readinessCheck });
  await registerIdentityRoutes(app, {
    env,
    store: identityStore,
    verifier: authVerifier,
    fetchImpl: options.authFetchImpl,
  });
  await registerContentRoutes(app, {
    env,
    identityStore,
    contentStore,
    storage: storageAdapter,
  });
  await registerLeadsRoutes(app, {
    env,
    identityStore,
    leadsStore,
    rateLimitMax: options.leadRateLimitMax,
  });

  app.setNotFoundHandler(async (request, reply) => {
    return reply
      .code(404)
      .send(formatErrorEnvelope('NOT_FOUND', 'The requested resource was not found.', request.id));
  });

  app.setErrorHandler(async (error: FastifyError | AppError | ZodError, request, reply) => {
    if (error instanceof AppError) {
      return reply
        .code(error.statusCode)
        .send(formatErrorEnvelope(error.code, error.message, request.id, error.fieldErrors));
    }

    if (error instanceof ZodError) {
      const fieldErrors: Record<string, string[]> = {};
      for (const issue of error.issues) {
        const key = issue.path.join('.') || 'body';
        fieldErrors[key] = [...(fieldErrors[key] ?? []), issue.message];
      }
      return reply
        .code(422)
        .send(formatErrorEnvelope('VALIDATION_ERROR', 'Request validation failed.', request.id, fieldErrors));
    }

    if ('validation' in error && error.validation) {
      return reply
        .code(422)
        .send(formatErrorEnvelope('VALIDATION_ERROR', 'Request validation failed.', request.id));
    }

    request.log.error({ errName: error.name }, 'Unhandled request error');
    return reply
      .code(500)
      .send(formatErrorEnvelope('INTERNAL_ERROR', 'An unexpected error occurred.', request.id));
  });

  return app;
}

async function start(): Promise<void> {
  const env = loadEnv();
  const app = await buildApp({ env });

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, 'Shutting down API server');
    await app.close();
    await disconnectPrisma();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ host: env.HOST, port: env.PORT });
}

const isDirectRun =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  start().catch((err) => {
    console.error('Fatal API startup error:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
