import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/rate-limit', () => ({
  checkRequestRateLimit: () => null,
  rateLimitExceededBody: () => ({ error: 'Rate limit exceeded' }),
  rateLimitHeaders: () => ({}),
}))

vi.mock('@/lib/request-id', () => ({
  resolveRequestId: (id: string | null) => id ?? 'req-test-id',
}))

describe('middleware dashboard auth redirect', () => {
  const originalPrivyAppId = process.env.NEXT_PUBLIC_PRIVY_APP_ID

  beforeEach(() => {
    process.env.NEXT_PUBLIC_PRIVY_APP_ID = 'clp_test_app_id'
  })

  afterEach(() => {
    if (originalPrivyAppId === undefined) {
      delete process.env.NEXT_PUBLIC_PRIVY_APP_ID
    } else {
      process.env.NEXT_PUBLIC_PRIVY_APP_ID = originalPrivyAppId
    }
  })

  it('redirects unauthenticated /dashboard requests to /login on the server', async () => {
    const { middleware } = await import('@/middleware')
    const req = new NextRequest('http://localhost:3000/dashboard/invoices')

    const res = middleware(req)

    expect(res.status).toBe(307)
    expect(res.headers.get('location')).toBe('http://localhost:3000/login')
  })

  it('allows /dashboard requests when a privy-token cookie is present', async () => {
    const { middleware } = await import('@/middleware')
    const req = new NextRequest('http://localhost:3000/dashboard', {
      headers: { cookie: 'privy-token=valid-session-token' },
    })

    const res = middleware(req)

    expect(res.status).toBe(200)
    expect(res.headers.get('location')).toBeNull()
  })

  it('does not redirect public routes like /login', async () => {
    const { middleware } = await import('@/middleware')
    const req = new NextRequest('http://localhost:3000/login')

    const res = middleware(req)

    expect(res.status).toBe(200)
  })
})
