import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { NextRequest } from 'next/server'

// Coverage test for scheduled cron jobs: every path in vercel.json must have
// a route handler, every handler must reject missing/wrong secrets, and every
// handler must succeed when called with the real CRON_SECRET. Cron routes
// that exist but are not scheduled must be explicitly allowlisted.

const ROOT = join(__dirname, '..')
const CRON_DIR = join(ROOT, 'app', 'api', 'cron')

// Cron routes that intentionally exist without a vercel.json schedule
// (e.g. manually triggered maintenance jobs). Add entries only with a reason.
const UNSCHEDULED_ALLOWLIST = new Set<string>([])

vi.mock('@/lib/db', () => {
  const defaultResult = (method: string) => {
    if (method.startsWith('find') || method === 'groupBy') return []
    if (method === 'count') return 0
    if (method === 'aggregate') return {}
    if (method.startsWith('update') || method.startsWith('delete'))
      return { count: 0 }
    return {}
  }
  const makeProxy = (): unknown =>
    new Proxy(
      {},
      {
        get: (_t, prop: string) => {
          if (prop === 'then') return undefined
          if (prop === '$transaction') {
            return (arg: unknown) =>
              typeof arg === 'function'
                ? (arg as (tx: unknown) => unknown)(makeProxy())
                : Promise.resolve([])
          }
          return (..._args: unknown[]) => Promise.resolve(defaultResult(prop))
        },
      },
    )
  return { prisma: makeProxy() }
})

vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
  logError: vi.fn(),
}))
vi.mock('@/lib/email', () => ({
  sendInvoiceCancelledEmail: vi.fn(),
  sendWebhookDisabledEmail: vi.fn(),
}))
vi.mock('@/lib/audit', () => ({ logAuditEvent: vi.fn() }))
vi.mock('@/lib/account-deletion', () => ({
  DELETION_STATUS: { PENDING: 'pending' },
  findDeletionBlockers: vi.fn().mockResolvedValue([]),
}))
vi.mock('@/lib/account-anonymization', () => ({
  ANONYMIZE_TRANSACTION_OPTIONS: {},
  anonymizeUser: vi.fn(),
}))
vi.mock('@/lib/trust-score', () => ({
  TRUST_SCORE_TTL_MS: 0,
  recomputeUserTrustScore: vi.fn(),
}))
vi.mock('@/lib/webhook-delivery', () => ({
  WEBHOOK_RETRY_CONFIG: {},
  attemptWebhookDelivery: vi.fn(),
  computeNextRetryDelayMs: vi.fn(() => 0),
}))

function vercelCronPaths(): string[] {
  const vercel = JSON.parse(readFileSync(join(ROOT, 'vercel.json'), 'utf8'))
  return (vercel.crons ?? []).map((c: { path: string }) => c.path)
}

function cronRouteName(path: string): string {
  return path.replace(/^\/api\/cron\//, '')
}

function cronRouteDirs(): string[] {
  return readdirSync(CRON_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(CRON_DIR, d.name, 'route.ts')))
    .map((d) => d.name)
}

const originalEnv = { ...process.env }

beforeEach(() => {
  process.env = { ...originalEnv }
  process.env.CRON_SECRET = 'test-cron-secret'
})

afterEach(() => {
  process.env = { ...originalEnv }
})

describe('vercel.json cron schedule coverage', () => {
  it('vercel.json parses and lists cron paths', () => {
    const paths = vercelCronPaths()
    expect(paths.length).toBeGreaterThan(0)
    for (const p of paths) expect(p).toMatch(/^\/api\/cron\//)
  })

  it('every scheduled cron path has a route handler', () => {
    const missing = vercelCronPaths()
      .map(cronRouteName)
      .filter((name) => !existsSync(join(CRON_DIR, name, 'route.ts')))
    expect(missing).toEqual([])
  })

  it('every cron route dir is scheduled or explicitly allowlisted', () => {
    const scheduled = new Set(vercelCronPaths().map(cronRouteName))
    const unscheduled = cronRouteDirs().filter(
      (name) => !scheduled.has(name) && !UNSCHEDULED_ALLOWLIST.has(name),
    )
    expect(unscheduled).toEqual([])
  })

  it('allowlist entries still correspond to real route dirs', () => {
    const dirs = new Set(cronRouteDirs())
    for (const name of UNSCHEDULED_ALLOWLIST) {
      expect(dirs.has(name)).toBe(true)
    }
  })
})

describe('cron route authentication', () => {
  const paths = vercelCronPaths()

  it.each(paths)('%s rejects requests without the secret', async (path) => {
    const name = cronRouteName(path)
    const { GET } = await import(`@/app/api/cron/${name}/route`)
    const res = await GET(new NextRequest(`http://localhost${path}`))
    expect(res.status).toBe(401)
  })

  it.each(paths)('%s rejects requests with a wrong secret', async (path) => {
    const name = cronRouteName(path)
    const { GET } = await import(`@/app/api/cron/${name}/route`)
    const res = await GET(
      new NextRequest(`http://localhost${path}`, {
        headers: { authorization: 'Bearer wrong-secret' },
      }),
    )
    expect(res.status).toBe(401)
  })

  it.each(paths)('%s succeeds with the CRON_SECRET', async (path) => {
    const name = cronRouteName(path)
    const { GET } = await import(`@/app/api/cron/${name}/route`)
    const res = await GET(
      new NextRequest(`http://localhost${path}`, {
        headers: { authorization: 'Bearer test-cron-secret' },
      }),
    )
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toBeTypeOf('object')
  })
})
