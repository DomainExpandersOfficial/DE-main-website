import type { FastifyServerOptions } from 'fastify';
import type { AppEnv } from './env.js';

export const REDACTED_LOG_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-csrf-token"]',
  'res.headers["set-cookie"]',
  '*.password',
  '*.passcode',
  '*.totpCode',
  '*.token',
  '*.access_token',
  '*.refresh_token',
  '*.secret',
  '*.qrCode',
  '*.uri',
  '*.factorId',
  '*.apiKey',
  '*.DATABASE_URL',
  '*.email',
  '*.phone',
  '*.contactValue',
  '*.brief',
  '*.resume',
] as const;

export function buildLoggerOptions(env: Pick<AppEnv, 'LOG_LEVEL'>): FastifyServerOptions['logger'] {
  return {
    level: env.LOG_LEVEL,
    redact: {
      paths: [...REDACTED_LOG_PATHS],
      censor: '[REDACTED]',
    },
  };
}
