import pino from 'pino';

const redactionPaths = [
  'req.headers.authorization',
  'authorization',
  'req.headers.cookie',
  'cookie',
  'req.headers["x-yc-signature"]',
  'x-yc-signature',
  'req.headers["moonpay-signature"]',
  'moonpay-signature',
  'req.headers["moonpay-signature-v2"]',
  'moonpay-signature-v2',
  'req.headers.signature',
  'signature',
  'apiKey',
  'api_key',
  'accessToken',
  'access_token',
  'refreshToken',
  'refresh_token',
  'secret',
  'clientSecret',
  'client_secret',
  'webhookSecret',
  'webhook_secret',
  'privateKey',
  'private_key',
  'password',
  'accountNumber',
  'twoFactorSecret',
];

const redact = {
  paths: redactionPaths,
  censor: '[Redacted]',
};

const sensitiveFieldNames = new Set([
  'authorization',
  'cookie',
  'x-yc-signature',
  'moonpay-signature',
  'moonpay-signature-v2',
  'signature',
  'apikey',
  'api_key',
  'accesstoken',
  'access_token',
  'refreshtoken',
  'refresh_token',
  'secret',
  'clientsecret',
  'client_secret',
  'webhooksecret',
  'webhook_secret',
  'privatekey',
  'private_key',
  'password',
  'accountnumber',
  'twofactorsecret',
]);

function stripSensitiveFields(value: any): any {
  if (Array.isArray(value)) return value.map(stripSensitiveFields)
  if (!value || typeof value !== 'object' || value instanceof Error || value instanceof Date) {
    return value
  }

  return Object.fromEntries(
    Object.entries(value).map(([key, nested]) => [
      key,
      sensitiveFieldNames.has(key.toLowerCase()) ? '[Redacted]' : stripSensitiveFields(nested),
    ])
  )
}

const isDevelopment = process.env.NODE_ENV === 'development';

const transport = isDevelopment
  ? {
    target: 'pino-pretty',
    options: {
      colorize: true,
      translateTime: 'SYS:standard',
      ignore: 'pid,hostname',
    },
  }
  : undefined;

export const logger = pino({
  level: process.env.LOG_LEVEL || (isDevelopment ? 'debug' : 'info'),
  base: {
    env: process.env.NODE_ENV,
    revision: process.env.VERCEL_GIT_COMMIT_SHA,
  },
  redact,
  transport,
});

export { redact };

/**
 * Runtime log level.
 *
 * `LOG_LEVEL` is read once at cold start, which means a level change only
 * reaches the instance that handled the request - every other serverless
 * instance keeps logging at the old level until it recycles. To fix that the
 * effective level is persisted in the shared `SystemConfig` table and every
 * instance re-reads it on a short TTL. `setRuntimeLogLevel` writes the row and
 * applies the level locally so the change propagates to all instances within
 * one TTL window without a redeploy.
 */

export const RUNTIME_LOG_LEVELS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const;
export type RuntimeLogLevel = (typeof RUNTIME_LOG_LEVELS)[number];

const RUNTIME_LOG_LEVEL_KEY = 'runtime.logLevel';
const LOG_LEVEL_CACHE_TTL_MS = 15_000;

let runtimeLogLevelCache: { level: string | null; expiresAt: number } = {
  level: null,
  expiresAt: 0,
};

export function getEnvLogLevel(): string {
  return process.env.LOG_LEVEL || (isDevelopment ? 'debug' : 'info');
}

export function isRuntimeLogLevel(level: unknown): level is RuntimeLogLevel {
  return typeof level === 'string' && (RUNTIME_LOG_LEVELS as readonly string[]).includes(level);
}

/** Apply a level to this instance and refresh the shared cache entry. */
export function applyRuntimeLogLevel(level: string): void {
  logger.level = level;
  runtimeLogLevelCache = { level, expiresAt: Date.now() + LOG_LEVEL_CACHE_TTL_MS };
}

/**
 * Effective level for this instance: the persisted runtime override when one
 * exists and is fresh, otherwise `LOG_LEVEL`/the environment default. DB
 * failures degrade to the env level so logging never breaks a request.
 */
export async function getEffectiveLogLevel(): Promise<string> {
  if (runtimeLogLevelCache.level && Date.now() < runtimeLogLevelCache.expiresAt) {
    return runtimeLogLevelCache.level;
  }
  if (typeof window !== 'undefined') {
    return getEnvLogLevel();
  }
  try {
    const { prisma } = await import('./db');
    const row = await prisma.systemConfig.findUnique({ where: { key: RUNTIME_LOG_LEVEL_KEY } });
    const level = row && isRuntimeLogLevel(row.value) ? row.value : getEnvLogLevel();
    runtimeLogLevelCache = { level, expiresAt: Date.now() + LOG_LEVEL_CACHE_TTL_MS };
    if (logger.level !== level) logger.level = level;
    return level;
  } catch {
    return getEnvLogLevel();
  }
}

/**
 * Persist a new runtime level (shared across instances) and apply it locally.
 * `changedBy` is stored on the row for audit and mirrored into the structured
 * log by the caller.
 */
export async function setRuntimeLogLevel(level: string, changedBy?: string): Promise<void> {
  const { prisma } = await import('./db');
  await prisma.systemConfig.upsert({
    where: { key: RUNTIME_LOG_LEVEL_KEY },
    update: { value: level, updatedBy: changedBy ?? null },
    create: { key: RUNTIME_LOG_LEVEL_KEY, value: level, updatedBy: changedBy ?? null },
  });
  applyRuntimeLogLevel(level);
}

/** Test hook: drop the cached level so the next read hits the store. */
export function resetRuntimeLogLevelCache(): void {
  runtimeLogLevelCache = { level: null, expiresAt: 0 };
}

// Warm the cache on server boot and re-read on the cache TTL so every
// instance converges on the persisted level without a redeploy. Client
// bundles skip this entirely (no DB access there).
if (typeof window === 'undefined') {
  void getEffectiveLogLevel();
  const refreshTimer = setInterval(() => {
    void getEffectiveLogLevel();
  }, LOG_LEVEL_CACHE_TTL_MS);
  refreshTimer.unref?.();
}

/**
 * Enhanced error logging that works with the new pino logger.
 */
export const logError = (error: unknown, errorInfo?: Record<string, unknown>) => {
  const err = error instanceof Error ? error : new Error(String(error));
  logger.error({ err, ...stripSensitiveFields(errorInfo) }, err.message);
};

// Also export standard pino methods for convenience if needed
export default logger;
