import { describe, it, expect, vi, beforeAll } from 'vitest'
import { readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { NextRequest } from 'next/server'

// Every webhook route under app/api/webhooks must reject unsigned and badly
// signed requests with 401 before any side effect runs. New webhook routes
// are picked up automatically by the directory enumeration — to exempt one,
// add it to UNSIGNED_ALLOWLIST with a justification.

const WEBHOOKS_DIR = join(__dirname, '..', 'app', 'api', 'webhooks')

// Webhook endpoints that are intentionally unauthenticated (e.g. provider
// callbacks verified by other means). Keep empty unless justified.
const UNSIGNED_ALLOWLIST = new Set<string>([])

const prismaCalls: string[] = []

vi.mock('@/lib/db', () => ({
  prisma: new Proxy(
    {},
    {
      get: (_t, model: string) =>
        new Proxy(
          {},
          {
            get: (_m, method: string) => {
              if (method === 'then') return undefined
              return (..._args: unknown[]) => {
                prismaCalls.push(`${model}.${method}`)
                return Promise.resolve(
                  method.startsWith('find') || method === 'groupBy'
                    ? []
                    : method === 'count'
                      ? 0
                      : {},
                )
              }
            },
          },
        ),
    },
  ),
}))

vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
  logError: vi.fn(),
}))
vi.mock('@/lib/email', () => ({
  sendPaymentReceivedEmail: vi.fn(),
  sendAdminAlertEmail: vi.fn(),
  sendWebhookDisabledEmail: vi.fn(),
}))
vi.mock('@/lib/stellar-funding', () => ({ fundNewWallet: vi.fn() }))
vi.mock('resend', () => ({ Resend: vi.fn().mockImplementation(() => ({})) }))

const webhookRoutes = readdirSync(WEBHOOKS_DIR, { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(join(WEBHOOKS_DIR, d.name, 'route.ts')))
  .map((d) => d.name)
  .filter((name) => !UNSIGNED_ALLOWLIST.has(name))

function signatureHeadersFor(name: string, mode: 'none' | 'bad'): Record<string, string> {
  if (mode === 'none') return {}
  switch (name) {
    case 'moonpay':
      return { 'moonpay-signature-v2': 't=1,s=deadbeef' }
    case 'offramp':
      return { 'x-yc-signature': 'bm90LWEtdmFsaWQtc2lnbmF0dXJl' }
    case 'privy':
      return {
        'svix-id': 'msg_test',
        'svix-timestamp': '1',
        'svix-signature': 'v1,AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
      }
    default:
      // Unknown webhook: send common signature header names so a verifier
      // that reads any of them still sees a bad value.
      return {
        'x-signature': 'bad',
        'x-hub-signature-256': 'sha256=bad',
        'moonpay-signature-v2': 't=1,s=bad',
        'x-yc-signature': 'bad',
        'svix-signature': 'v1,bad',
      }
  }
}

function webhookRequest(name: string, headers: Record<string, string>): NextRequest {
  return new NextRequest(`http://localhost/api/webhooks/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ type: 'test.event', data: { id: 'evt_1' } }),
  })
}

beforeAll(() => {
  process.env.MOONPAY_WEBHOOK_KEY = 'test-moonpay-secret'
  process.env.OFFRAMP_WEBHOOK_SECRET = 'test-offramp-secret'
  process.env.PRIVY_WEBHOOK_SECRET = 'test-privy-secret'
  process.env.RESEND_API_KEY = 'test-resend-key'
})

describe('webhook route coverage', () => {
  it('enumerates at least one webhook route', () => {
    expect(webhookRoutes.length).toBeGreaterThan(0)
  })

  it('allowlist only contains real webhook dirs', () => {
    const dirs = new Set(
      readdirSync(WEBHOOKS_DIR, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name),
    )
    for (const name of UNSIGNED_ALLOWLIST) expect(dirs.has(name)).toBe(true)
  })
})

describe.each(webhookRoutes)('POST /api/webhooks/%s', (name) => {
  it('rejects an unsigned request with 401 and no side effects', async () => {
    prismaCalls.length = 0
    const { POST } = await import(`@/app/api/webhooks/${name}/route`)
    const res = await POST(webhookRequest(name, signatureHeadersFor(name, 'none')))
    expect(res.status).toBe(401)
    expect(prismaCalls).toEqual([])
  })

  it('rejects a badly signed request with 401 and no side effects', async () => {
    prismaCalls.length = 0
    const { POST } = await import(`@/app/api/webhooks/${name}/route`)
    const res = await POST(webhookRequest(name, signatureHeadersFor(name, 'bad')))
    expect(res.status).toBe(401)
    expect(prismaCalls).toEqual([])
  })
})
