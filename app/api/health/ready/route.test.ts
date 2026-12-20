import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'

const { queryRawMock } = vi.hoisted(() => ({ queryRawMock: vi.fn() }))

vi.mock('@/lib/db', () => ({
  prisma: { $queryRaw: queryRawMock },
}))

import { GET } from './route'
import { GET as livenessGET } from '../route'

const ENV_KEYS = ['RESEND_API_KEY', 'RESEND_FROM', 'NEXT_PUBLIC_STELLAR_HORIZON_URL'] as const
const savedEnv: Record<string, string | undefined> = {}

beforeEach(() => {
  vi.clearAllMocks()
  for (const k of ENV_KEYS) {
    savedEnv[k] = process.env[k]
    delete process.env[k]
  }
  process.env.RESEND_API_KEY = 're_test'
  process.env.RESEND_FROM = 'LancePay <noreply@example.com>'
  global.fetch = vi.fn()
})

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k]
    else process.env[k] = savedEnv[k]
  }
  vi.unstubAllGlobals()
})

function horizonOk() {
  ;(global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
    new Response('{}', { status: 200 }),
  )
}

describe('GET /api/health', () => {
  it('returns liveness without touching dependencies', async () => {
    const res = await livenessGET()
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ status: 'ok' })
    expect(queryRawMock).not.toHaveBeenCalled()
    expect(global.fetch).not.toHaveBeenCalled()
  })
})

describe('GET /api/health/ready', () => {
  it('returns 200 when all dependencies are healthy', async () => {
    queryRawMock.mockResolvedValue([{ '?column?': 1 }])
    horizonOk()
    const res = await GET(new NextRequest('http://localhost/api/health/ready'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.status).toBe('ready')
    expect(body.checks.postgres.status).toBe('ok')
    expect(body.checks.horizon.status).toBe('ok')
    expect(body.checks.resend.status).toBe('ok')
    for (const c of Object.values(body.checks) as Array<{ latencyMs: number }>) {
      expect(c.latencyMs).toBeGreaterThanOrEqual(0)
    }
  })

  it('returns 503 with postgres down', async () => {
    queryRawMock.mockRejectedValue(new Error('connection refused'))
    horizonOk()
    const res = await GET(new NextRequest('http://localhost/api/health/ready'))
    expect(res.status).toBe(503)
    const body = await res.json()
    expect(body.status).toBe('degraded')
    expect(body.checks.postgres.status).toBe('error')
    expect(body.checks.horizon.status).toBe('ok')
  })

  it('returns 503 when Horizon times out or errors', async () => {
    queryRawMock.mockResolvedValue([])
    ;(global.fetch as ReturnType<typeof vi.fn>).mockRejectedValue(
      new DOMException('The operation timed out', 'TimeoutError'),
    )
    const res = await GET(new NextRequest('http://localhost/api/health/ready'))
    expect(res.status).toBe(503)
    const body = await res.json()
    expect(body.checks.horizon.status).toBe('error')
    expect(body.checks.postgres.status).toBe('ok')
  })

  it('returns 503 when Horizon responds non-OK', async () => {
    queryRawMock.mockResolvedValue([])
    ;(global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
      new Response('err', { status: 502 }),
    )
    const res = await GET(new NextRequest('http://localhost/api/health/ready'))
    expect(res.status).toBe(503)
    const body = await res.json()
    expect(body.checks.horizon.status).toBe('error')
  })

  it('reports resend as unconfigured without env vars', async () => {
    queryRawMock.mockResolvedValue([])
    horizonOk()
    delete process.env.RESEND_API_KEY
    const res = await GET(new NextRequest('http://localhost/api/health/ready'))
    expect(res.status).toBe(503)
    const body = await res.json()
    expect(body.checks.resend.status).toBe('unconfigured')
  })

  it('never leaks secrets or hostnames in the response', async () => {
    queryRawMock.mockResolvedValue([])
    horizonOk()
    process.env.NEXT_PUBLIC_STELLAR_HORIZON_URL = 'https://horizon.stellar.org'
    const res = await GET(new NextRequest('http://localhost/api/health/ready'))
    const text = await res.text()
    expect(text).not.toContain('horizon.stellar.org')
    expect(text).not.toContain('re_test')
    expect(text).not.toContain('noreply@example.com')
  })
})
