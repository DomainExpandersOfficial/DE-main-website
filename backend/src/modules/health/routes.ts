import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ReadinessCheck } from '../../lib/db.js';
import { formatErrorEnvelope } from '../../lib/errors.js';

export interface HealthRouteOptions {
  readinessCheck: ReadinessCheck;
}

const okSchema = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['ok'] },
    service: { type: 'string' },
    timestamp: { type: 'string', format: 'date-time' },
  },
  required: ['status', 'service', 'timestamp'],
};

const readyErrorSchema = {
  type: 'object',
  properties: {
    error: {
      type: 'object',
      properties: {
        code: { type: 'string', enum: ['SERVICE_UNAVAILABLE'] },
        message: { type: 'string' },
        requestId: { type: 'string' },
      },
      required: ['code', 'message', 'requestId'],
    },
  },
  required: ['error'],
};

export async function registerHealthRoutes(
  app: FastifyInstance,
  options: HealthRouteOptions
): Promise<void> {
  const liveHandler = async () => ({
    status: 'ok' as const,
    service: 'domain-expanders-api',
    timestamp: new Date().toISOString(),
  });

  const readyHandler = async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      await options.readinessCheck();
      return {
        status: 'ok' as const,
        service: 'domain-expanders-api',
        timestamp: new Date().toISOString(),
      };
    } catch (err) {
      // Never expose connection details or raw database errors in HTTP responses.
      request.log.warn(
        { errName: err instanceof Error ? err.name : 'UnknownError' },
        'Readiness check failed'
      );
      return reply
        .code(503)
        .send(
          formatErrorEnvelope(
            'SERVICE_UNAVAILABLE',
            'Service dependencies are temporarily unavailable.',
            request.id
          )
        );
    }
  };

  const liveRouteOpts = {
    schema: {
      tags: ['health'],
      summary: 'Process liveness probe',
      response: { 200: okSchema },
    },
  };

  const readyRouteOpts = {
    schema: {
      tags: ['health'],
      summary: 'Dependency readiness probe (with timeout)',
      response: {
        200: okSchema,
        503: readyErrorSchema,
      },
    },
  };

  app.get('/health/live', liveRouteOpts, liveHandler);
  app.get('/health/ready', readyRouteOpts, readyHandler);
  app.get('/api/v1/health/live', { schema: { ...liveRouteOpts.schema, hide: false } }, liveHandler);
  app.get('/api/v1/health/ready', { schema: { ...readyRouteOpts.schema, hide: false } }, readyHandler);
}
