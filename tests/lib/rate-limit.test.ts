import { describe, it, expect, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { middleware } from '@/middleware'
import {
  RouteRateLimiter,
  buildRateLimitResponse,
  checkRequestRateLimit,
  isKycRateLimitBypassed,
  kycSubmitHourly,
  kycSubmitDaily,
  kycSubmitGlobal,
  kycStatusLimiter,
  rateLimitExceededBody,
  rateLimitHeaders,
} from '@/lib/rate-limit'

describe('RouteRateLimiter', () => {
  let limiter: RouteRateLimiter

  beforeEach(() => {
    limiter = new RouteRateLimiter({ id: `test-${Date.now()}`, maxRequests: 3, windowMs: 60_000 })
  })

  it('allows requests under the limit', () => {
    const r1 = limiter.check('user-1')
    expect(r1.allowed).toBe(true)
    expect(r1.limit).toBe(3)
    expect(r1.remaining).toBe(2)
  })

  it('blocks after limit is reached', () => {
    limiter.check('user-1')
    limiter.check('user-1')
    limiter.check('user-1')
    const r4 = limiter.check('user-1')
    expect(r4.allowed).toBe(false)
    expect(r4.remaining).toBe(0)
  })

  it('limits are per-identifier (no cross-contamination)', () => {
    limiter.check('user-1')
    limiter.check('user-1')
    limiter.check('user-1')
    const r = limiter.check('user-2')
    expect(r.allowed).toBe(true)
  })

  it('resets counter after window expires', async () => {
    const fastLimiter = new RouteRateLimiter({ id: `fast-${Date.now()}`, maxRequests: 1, windowMs: 50 })
    fastLimiter.check('user-1')
    expect(fastLimiter.check('user-1').allowed).toBe(false)
    await new Promise((r) => setTimeout(r, 60))
    expect(fastLimiter.check('user-1').allowed).toBe(true)
  })

  it('reset() clears the counter for an identifier', () => {
    limiter.check('user-1')
    limiter.check('user-1')
    limiter.check('user-1')
    limiter.reset('user-1')
    expect(limiter.check('user-1').allowed).toBe(true)
  })
})

describe('buildRateLimitResponse', () => {
  it('returns 429 status', async () => {
    const result = { policyId: 'test', allowed: false, limit: 3, remaining: 0, resetAt: Date.now() + 60_000 }
    const response = buildRateLimitResponse(result)
    expect(response.status).toBe(429)
  })

  it('includes required rate-limit headers', async () => {
    const resetAt = Date.now() + 60_000
    const result = { policyId: 'test', allowed: false, limit: 3, remaining: 0, resetAt }
    const response = buildRateLimitResponse(result)
    expect(response.headers.get('X-RateLimit-Limit')).toBe('3')
    expect(response.headers.get('X-RateLimit-Remaining')).toBe('0')
    expect(response.headers.get('X-RateLimit-Reset')).toBe(
      Math.floor(resetAt / 1000).toString(),
    )
    expect(Number(response.headers.get('Retry-After'))).toBeGreaterThan(0)
  })

  it('response body contains error and resetAt ISO string', async () => {
    const result = { policyId: 'test', allowed: false, limit: 3, remaining: 0, resetAt: Date.now() + 60_000 }
    const response = buildRateLimitResponse(result)
    const body = await response.json()
    expect(body.error).toMatch(/rate limit/i)
    expect(body.resetAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
  })
})

describe('middleware / route-limiter parity', () => {
  function authRequest(ip: string) {
    return new NextRequest('http://localhost/api/auth/session', {
      headers: { 'x-real-ip': ip },
    })
  }

  it('produces identical results through both entry points', () => {
    const ip = `198.51.100.${Math.floor(Math.random() * 200) + 1}`
    const routeLimiter = new RouteRateLimiter({
      id: 'api-auth',
      maxRequests: 30,
      windowMs: 60_000,
    })

    // Exhaust the api-auth window via the middleware entry point.
    let last: ReturnType<typeof checkRequestRateLimit> = null
    for (let i = 0; i < 30; i++) {
      last = checkRequestRateLimit(authRequest(ip))
      expect(last?.allowed).toBe(true)
    }

    // The route limiter sharing the same policy id sees the same window.
    const viaRoute = routeLimiter.check(ip)
    const viaMiddleware = checkRequestRateLimit(authRequest(ip))

    expect(viaRoute.allowed).toBe(false)
    expect(viaMiddleware?.allowed).toBe(false)
    expect(viaRoute.policyId).toBe(viaMiddleware?.policyId)
    expect(viaRoute.limit).toBe(viaMiddleware?.limit)
    expect(viaRoute.remaining).toBe(viaMiddleware?.remaining)
    expect(viaRoute.resetAt).toBe(viaMiddleware?.resetAt)
    routeLimiter.reset(ip)
  })

  it('middleware and route limiter emit the same 429 body shape and header units', async () => {
    const ip = `203.0.113.${Math.floor(Math.random() * 200) + 1}`

    // Drive the middleware policy to exhaustion.
    let blocked: Response | null = null
    for (let i = 0; i < 31; i++) {
      const res = middleware(authRequest(ip))
      if (res.status === 429) {
        blocked = res
        break
      }
    }
    expect(blocked).not.toBeNull()

    const middlewareBody = await blocked!.json()
    const routeResponse = buildRateLimitResponse({
      policyId: 'api-auth',
      allowed: false,
      limit: 30,
      remaining: 0,
      resetAt: Date.now() + 60_000,
    })
    const routeBody = await routeResponse.json()

    // Identical body shape.
    expect(Object.keys(middlewareBody).sort()).toEqual(Object.keys(routeBody).sort())
    expect(middlewareBody).toMatchObject({
      error: expect.any(String),
      limit: 30,
      remaining: 0,
      resetAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    })

    // X-RateLimit-Reset is epoch seconds (~10 digits), never milliseconds.
    const resetHeader = blocked!.headers.get('X-RateLimit-Reset')
    expect(resetHeader).toMatch(/^\d{10}$/)
    expect(Number(resetHeader)).toBeGreaterThan(1_000_000_000)
    expect(Number(resetHeader)).toBeLessThan(10_000_000_000)

    // Shared helpers agree with what the middleware emitted.
    const expected = rateLimitHeaders({
      policyId: 'api-auth',
      allowed: false,
      limit: 30,
      remaining: 0,
      resetAt: Number(resetHeader) * 1000,
    })
    expect(blocked!.headers.get('X-RateLimit-Limit')).toBe(expected['X-RateLimit-Limit'])
    expect(blocked!.headers.get('X-RateLimit-Policy')).toBe('api-auth')
    expect(Number(blocked!.headers.get('Retry-After'))).toBeGreaterThan(0)

    // Body produced by the shared helper matches the emitted shape.
    expect(rateLimitExceededBody({
      policyId: 'api-auth',
      allowed: false,
      limit: 30,
      remaining: 0,
      resetAt: Date.now() + 60_000,
    })).toEqual({
      error: expect.any(String),
      code: 'RATE_LIMITED',
      limit: 30,
      remaining: 0,
      resetAt: expect.any(String),
    })

    new RouteRateLimiter({ id: 'api-auth', maxRequests: 30, windowMs: 60_000 }).reset(ip)
  })
})

describe('isKycRateLimitBypassed', () => {
  it('returns false for unknown user', () => {
    expect(isKycRateLimitBypassed('unknown-id')).toBe(false)
  })
})

describe('KYC limiter configurations', () => {
  it('kycSubmitHourly allows 3 then blocks', () => {
    const id = `hourly-test-${Date.now()}`
    expect(kycSubmitHourly.check(id).allowed).toBe(true)
    expect(kycSubmitHourly.check(id).allowed).toBe(true)
    expect(kycSubmitHourly.check(id).allowed).toBe(true)
    expect(kycSubmitHourly.check(id).allowed).toBe(false)
    kycSubmitHourly.reset(id)
  })

  it('kycSubmitDaily allows 10 then blocks', () => {
    const id = `daily-test-${Date.now()}`
    for (let i = 0; i < 10; i++) {
      expect(kycSubmitDaily.check(id).allowed).toBe(true)
    }
    expect(kycSubmitDaily.check(id).allowed).toBe(false)
    kycSubmitDaily.reset(id)
  })

  it('kycSubmitGlobal allows 100 per minute', () => {
    const id = `global-test-${Date.now()}`
    for (let i = 0; i < 100; i++) {
      expect(kycSubmitGlobal.check(id).allowed).toBe(true)
    }
    expect(kycSubmitGlobal.check(id).allowed).toBe(false)
    kycSubmitGlobal.reset(id)
  })

  it('kycStatusLimiter allows 30 per minute', () => {
    const id = `status-test-${Date.now()}`
    for (let i = 0; i < 30; i++) {
      expect(kycStatusLimiter.check(id).allowed).toBe(true)
    }
    expect(kycStatusLimiter.check(id).allowed).toBe(false)
    kycStatusLimiter.reset(id)
  })
})

describe('money-path and webhook rate-limit policies', () => {
  function request(path: string, method: string, ip: string) {
    return new NextRequest(`http://localhost${path}`, {
      method,
      headers: { 'x-real-ip': ip },
    })
  }

  function uniqueIp() {
    return `198.51.100.${Math.floor(Math.random() * 200) + 1}`
  }

  const policies = [
    {
      id: 'api-withdrawals',
      path: '/api/withdrawals',
      method: 'POST',
      defaultLimit: 20,
      envVar: 'RATE_LIMIT_WITHDRAWALS_PER_MINUTE',
    },
    {
      id: 'api-bank-accounts',
      path: '/api/bank-accounts',
      method: 'POST',
      defaultLimit: 30,
      envVar: 'RATE_LIMIT_BANK_ACCOUNTS_PER_MINUTE',
    },
    {
      id: 'api-webhooks',
      path: '/api/webhooks/moonpay',
      method: 'POST',
      defaultLimit: 240,
      envVar: 'RATE_LIMIT_WEBHOOKS_PER_MINUTE',
    },
  ] as const

  for (const policy of policies) {
    it(`${policy.id} allows requests under the limit then returns a stable 429`, async () => {
      const ip = uniqueIp()

      let last: ReturnType<typeof checkRequestRateLimit> = null
      for (let i = 0; i < policy.defaultLimit; i++) {
        last = checkRequestRateLimit(request(policy.path, policy.method, ip))
        expect(last?.allowed).toBe(true)
        expect(last?.policyId).toBe(policy.id)
      }

      const blocked = checkRequestRateLimit(request(policy.path, policy.method, ip))
      expect(blocked?.allowed).toBe(false)
      expect(blocked?.policyId).toBe(policy.id)

      // The middleware entry point emits 429 + Retry-After + stable code.
      const res = middleware(request(policy.path, policy.method, ip))
      expect(res.status).toBe(429)
      expect(Number(res.headers.get('Retry-After'))).toBeGreaterThan(0)
      expect(res.headers.get('X-RateLimit-Policy')).toBe(policy.id)
      const body = await res.json()
      expect(body.code).toBe('RATE_LIMITED')
      expect(body.limit).toBe(policy.defaultLimit)
    })

    it(`${policy.id} resets after the window expires`, () => {
      vi.useFakeTimers()
      try {
        const ip = uniqueIp()
        const start = new Date('2026-01-01T00:00:00Z').getTime()
        vi.setSystemTime(start)

        const limiter = new RouteRateLimiter({
          id: policy.id,
          maxRequests: 2,
          windowMs: 60_000,
        })
        limiter.check(ip)
        limiter.check(ip)
        expect(limiter.check(ip).allowed).toBe(false)

        // Same instant: still blocked. Past the window: allowed again.
        expect(limiter.check(ip).allowed).toBe(false)
        vi.setSystemTime(start + 60_001)
        expect(limiter.check(ip).allowed).toBe(true)
        limiter.reset(ip)
      } finally {
        vi.useRealTimers()
      }
    })
  }

  it('bank-accounts policy covers nested paths like /api/bank-accounts/add', () => {
    const ip = uniqueIp()
    const result = checkRequestRateLimit(
      request('/api/bank-accounts/add', 'POST', ip)
    )
    expect(result?.policyId).toBe('api-bank-accounts')
    expect(result?.allowed).toBe(true)
  })

  it('webhook policy only applies to POST ingress', () => {
    const ip = uniqueIp()
    expect(
      checkRequestRateLimit(request('/api/webhooks/moonpay', 'GET', ip))
    ).toBeNull()
    expect(
      checkRequestRateLimit(request('/api/webhooks/moonpay', 'POST', ip))?.policyId
    ).toBe('api-webhooks')
  })

  it('unrelated API paths are not matched by the new policies', () => {
    const ip = uniqueIp()
    expect(
      checkRequestRateLimit(request('/api/invoices', 'POST', ip))
    ).toBeNull()
  })

  it('policy limits are configurable via environment variables', async () => {
    const envBackup = process.env.RATE_LIMIT_WITHDRAWALS_PER_MINUTE
    process.env.RATE_LIMIT_WITHDRAWALS_PER_MINUTE = '3'
    vi.resetModules()
    try {
      const fresh = await import('@/lib/rate-limit')
      const ip = uniqueIp()
      for (let i = 0; i < 3; i++) {
        expect(
          fresh.checkRequestRateLimit(request('/api/withdrawals', 'POST', ip))?.allowed
        ).toBe(true)
      }
      const blocked = fresh.checkRequestRateLimit(
        request('/api/withdrawals', 'POST', ip)
      )
      expect(blocked?.allowed).toBe(false)
      expect(blocked?.limit).toBe(3)
    } finally {
      if (envBackup === undefined) {
        delete process.env.RATE_LIMIT_WITHDRAWALS_PER_MINUTE
      } else {
        process.env.RATE_LIMIT_WITHDRAWALS_PER_MINUTE = envBackup
      }
      vi.resetModules()
    }
  })

  it('invalid env values fall back to the safe default', async () => {
    const envBackup = process.env.RATE_LIMIT_BANK_ACCOUNTS_PER_MINUTE
    process.env.RATE_LIMIT_BANK_ACCOUNTS_PER_MINUTE = 'not-a-number'
    vi.resetModules()
    try {
      const fresh = await import('@/lib/rate-limit')
      const ip = uniqueIp()
      const result = fresh.checkRequestRateLimit(
        request('/api/bank-accounts', 'POST', ip)
      )
      expect(result?.limit).toBe(30)
    } finally {
      if (envBackup === undefined) {
        delete process.env.RATE_LIMIT_BANK_ACCOUNTS_PER_MINUTE
      } else {
        process.env.RATE_LIMIT_BANK_ACCOUNTS_PER_MINUTE = envBackup
      }
      vi.resetModules()
    }
  })
})
