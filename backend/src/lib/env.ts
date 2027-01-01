import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'staging', 'production']).default('development'),
  HOST: z.string().min(1).default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z
    .string()
    .min(1)
    .refine(
      (val) => val.startsWith('postgres://') || val.startsWith('postgresql://'),
      'DATABASE_URL must be a postgres:// or postgresql:// connection string.'
    ),
  READINESS_TIMEOUT_MS: z.coerce.number().int().min(100).max(15000).default(2000),
  ALLOWED_ORIGINS: z.string().default('http://localhost:5173'),
  ENABLE_DOCS: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  WORKER_POLL_INTERVAL_MS: z.coerce.number().int().min(250).max(60000).default(2000),
  WORKER_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(5),
  WORKER_LEASE_SECONDS: z.coerce.number().int().min(10).max(600).default(60),
  CACHE_PURGE_WEBHOOK_URL: z.string().url().optional(),
  SESSION_COOKIE_NAME: z.string().min(1).default('de_session'),
  CSRF_COOKIE_NAME: z.string().min(1).default('de_csrf'),
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(24),
  INVITATION_TTL_HOURS: z.coerce.number().int().min(1).max(168).default(72),
  COOKIE_SECURE: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === 'true')),
  SUPABASE_URL: z.string().url().optional(),
  SUPABASE_ANON_KEY: z.string().min(10).optional(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(10).optional(),
  SUPABASE_STORAGE_PUBLIC_BUCKET: z.string().min(1).default('de-public'),
  SUPABASE_STORAGE_PRIVATE_BUCKET: z.string().min(1).default('de-private'),
  RESEND_API_KEY: z.string().min(5).optional(),
  EMAIL_FROM: z.string().min(3).optional(),
  SALES_INBOX_EMAIL: z.string().email().optional(),
  BACKUP_DIR: z.string().min(1).optional(),
  BACKUP_ALERT_WEBHOOK_URL: z.string().url().optional(),
  BACKUP_RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  BACKUP_RETENTION_MIN_COMPLETE: z.coerce.number().int().min(1).max(100).default(3),
});

export type AppEnv = Omit<z.infer<typeof envSchema>, 'COOKIE_SECURE'> & {
  COOKIE_SECURE: boolean;
  allowedOriginsList: string[];
};

export function loadEnv(source: Record<string, string | undefined> = process.env): AppEnv {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }

  const allowedOriginsList = parsed.data.ALLOWED_ORIGINS.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  if (parsed.data.NODE_ENV === 'production' && allowedOriginsList.includes('*')) {
    throw new Error('Invalid environment configuration: ALLOWED_ORIGINS cannot contain "*" in production.');
  }

  const cookieSecure =
    parsed.data.COOKIE_SECURE ??
    (parsed.data.NODE_ENV === 'production' || parsed.data.NODE_ENV === 'staging');

  return { ...parsed.data, COOKIE_SECURE: cookieSecure, allowedOriginsList };
}
