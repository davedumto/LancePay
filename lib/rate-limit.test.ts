import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  RouteRateLimiter,
  getKycBypassIds,
  isKycRateLimitBypassed,
} from './rate-limit'

vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }))

describe('RouteRateLimiter window boundaries', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('allows requests up to and including the exact limit', () => {
    const limiter = new RouteRateLimiter({ id: 'boundary-1', maxRequests: 3, windowMs: 1000 })
    expect(limiter.check('user-a').allowed).toBe(true)
    expect(limiter.check('user-a').allowed).toBe(true)
    const third = limiter.check('user-a')
    expect(third.allowed).toBe(true)
    expect(third.remaining).toBe(0)
  })

  it('denies the request one past the exact limit', () => {
    const limiter = new RouteRateLimiter({ id: 'boundary-2', maxRequests: 2, windowMs: 1000 })
    limiter.check('user-a')
    limiter.check('user-a')
    const third = limiter.check('user-a')
    expect(third.allowed).toBe(false)
    expect(third.remaining).toBe(0)
  })

  it('denies at the window edge one millisecond before reset', () => {
    const limiter = new RouteRateLimiter({ id: 'boundary-3', maxRequests: 1, windowMs: 1000 })
    limiter.check('user-a')
    vi.setSystemTime(999)
    expect(limiter.check('user-a').allowed).toBe(false)
  })

  it('allows a fresh window exactly at the reset instant', () => {
    const limiter = new RouteRateLimiter({ id: 'boundary-4', maxRequests: 1, windowMs: 1000 })
    const first = limiter.check('user-a')
    vi.setSystemTime(first.resetAt)
    const afterReset = limiter.check('user-a')
    expect(afterReset.allowed).toBe(true)
    expect(afterReset.remaining).toBe(0)
  })

  it('a fresh window after reset gets a full new quota, not a carried-over count', () => {
    const limiter = new RouteRateLimiter({ id: 'boundary-5', maxRequests: 2, windowMs: 1000 })
    limiter.check('user-a')
    limiter.check('user-a')
    expect(limiter.check('user-a').allowed).toBe(false)

    vi.setSystemTime(1000)
    const first = limiter.check('user-a')
    const second = limiter.check('user-a')
    expect(first.allowed).toBe(true)
    expect(second.allowed).toBe(true)
  })
})

describe('RouteRateLimiter key isolation', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('isolates quota between different identifiers under the same policy', () => {
    const limiter = new RouteRateLimiter({ id: 'isolation-1', maxRequests: 1, windowMs: 1000 })
    expect(limiter.check('user-a').allowed).toBe(true)
    expect(limiter.check('user-a').allowed).toBe(false)
    // A different identifier (e.g. a different route/user) gets its own quota.
    expect(limiter.check('user-b').allowed).toBe(true)
  })

  it('isolates quota between two different policies for the same identifier', () => {
    const limiterA = new RouteRateLimiter({ id: 'policy-a', maxRequests: 1, windowMs: 1000 })
    const limiterB = new RouteRateLimiter({ id: 'policy-b', maxRequests: 1, windowMs: 1000 })
    expect(limiterA.check('same-user').allowed).toBe(true)
    expect(limiterA.check('same-user').allowed).toBe(false)
    // Exhausting policy A must not affect policy B's quota for the same user.
    expect(limiterB.check('same-user').allowed).toBe(true)
  })

  it('reset() only clears the targeted identifier', () => {
    const limiter = new RouteRateLimiter({ id: 'isolation-2', maxRequests: 1, windowMs: 1000 })
    limiter.check('user-a')
    limiter.check('user-b')
    limiter.reset('user-a')
    expect(limiter.check('user-a').allowed).toBe(true)
    expect(limiter.check('user-b').allowed).toBe(false)
  })
})

describe('RouteRateLimiter.peek', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('returns null when no requests have been made', () => {
    const limiter = new RouteRateLimiter({ id: 'peek-1', maxRequests: 2, windowMs: 1000 })
    expect(limiter.peek('user-a')).toBeNull()
  })

  it('does not consume quota', () => {
    const limiter = new RouteRateLimiter({ id: 'peek-2', maxRequests: 1, windowMs: 1000 })
    limiter.check('user-a')
    limiter.peek('user-a')
    limiter.peek('user-a')
    expect(limiter.check('user-a').allowed).toBe(false)
  })

  it('returns null once the window has expired', () => {
    const limiter = new RouteRateLimiter({ id: 'peek-3', maxRequests: 1, windowMs: 1000 })
    limiter.check('user-a')
    vi.setSystemTime(1000)
    expect(limiter.peek('user-a')).toBeNull()
  })
})

describe('KYC rate-limit bypass', () => {
  const originalEnv = { ...process.env }

  afterEach(() => {
    process.env = { ...originalEnv }
  })

  it('returns configured bypass ids outside production', () => {
    process.env.NODE_ENV = 'test'
    process.env.KYC_RATE_LIMIT_BYPASS_IDS = 'user-1, user-2'
    expect(getKycBypassIds()).toEqual(new Set(['user-1', 'user-2']))
  })

  it('refuses all bypass ids in production without an explicit override', () => {
    process.env.NODE_ENV = 'production'
    process.env.KYC_RATE_LIMIT_BYPASS_IDS = 'user-1'
    delete process.env.ALLOW_KYC_RATE_LIMIT_BYPASS
    delete process.env.ALLOW_KYC_RATE_LIMIT_BYPASS_IN_PRODUCTION
    expect(getKycBypassIds()).toEqual(new Set())
  })

  it('honors the bypass in production when ALLOW_KYC_RATE_LIMIT_BYPASS is true', () => {
    process.env.NODE_ENV = 'production'
    process.env.KYC_RATE_LIMIT_BYPASS_IDS = 'user-1'
    process.env.ALLOW_KYC_RATE_LIMIT_BYPASS = 'true'
    expect(getKycBypassIds()).toEqual(new Set(['user-1']))
  })

  it('isKycRateLimitBypassed returns false for an empty userId', () => {
    expect(isKycRateLimitBypassed('')).toBe(false)
  })

  it('isKycRateLimitBypassed returns true and logs for a bypassed user', async () => {
    process.env.NODE_ENV = 'test'
    process.env.KYC_RATE_LIMIT_BYPASS_IDS = 'bypassed-user'
    const { logger } = await import('@/lib/logger')
    expect(isKycRateLimitBypassed('bypassed-user')).toBe(true)
    expect(logger.warn).toHaveBeenCalled()
  })
})
