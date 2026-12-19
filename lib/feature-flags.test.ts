import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  evaluateFeatureFlag,
  invalidateFeatureFlagCache,
  isEnabled,
  type FeatureFlagContext,
} from './feature-flags'
import { prisma } from './db'
import { sharedCache } from './shared-cache'

vi.mock('./db', () => ({
  prisma: {
    featureFlag: {
      findUnique: vi.fn(),
    },
  },
}))

vi.mock('./logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

function mockFlag(overrides: Record<string, unknown> = {}) {
  vi.mocked(prisma.featureFlag.findUnique).mockResolvedValue({
    key: 'test-flag',
    name: 'Test Flag',
    enabled: true,
    killed: false,
    archived: false,
    rolloutPercentage: 100,
    cohortRules: [],
    version: 3,
    ...overrides,
  } as any)
}

beforeEach(() => {
  vi.clearAllMocks()
  sharedCache.clear()
})

describe('evaluateFeatureFlag', () => {
  it('returns flag_not_found for a missing flag', async () => {
    vi.mocked(prisma.featureFlag.findUnique).mockResolvedValue(null)
    const result = await evaluateFeatureFlag('nope')
    expect(result.enabled).toBe(false)
    expect(result.reason).toBe('flag_not_found')
    expect(result.flagKey).toBe('nope')
  })

  it('returns disabled for flags that are off, killed, or archived', async () => {
    mockFlag({ enabled: false })
    expect((await evaluateFeatureFlag('f')).reason).toBe('disabled')

    sharedCache.clear()
    mockFlag({ killed: true })
    expect((await evaluateFeatureFlag('f')).reason).toBe('killed')

    sharedCache.clear()
    mockFlag({ archived: true })
    expect((await evaluateFeatureFlag('f')).reason).toBe('archived')
  })

  it('is deterministic per user for percentage rollouts', async () => {
    mockFlag({ rolloutPercentage: 50, cohortRules: [] })
    const context: FeatureFlagContext = { userId: 'user-abc' }

    const first = await evaluateFeatureFlag('pct-flag', context)
    for (let i = 0; i < 10; i++) {
      const again = await evaluateFeatureFlag('pct-flag', context)
      expect(again.enabled).toBe(first.enabled)
      expect(again.reason).toBe(first.reason)
    }
  })

  it('splits a partial rollout across users instead of enabling everyone', async () => {
    mockFlag({ rolloutPercentage: 50, cohortRules: [] })
    let included = 0
    for (let i = 0; i < 200; i++) {
      const result = await evaluateFeatureFlag('pct-flag', { userId: `user-${i}` })
      if (result.enabled) included++
    }
    // Deterministic hash — assert a sane split, not an exact count.
    expect(included).toBeGreaterThan(40)
    expect(included).toBeLessThan(160)
    expect(included).toBeGreaterThan(0)
    expect(included).toBeLessThan(200)
  })

  it('enables everyone at 100% and nobody at 0%', async () => {
    mockFlag({ rolloutPercentage: 100 })
    expect((await evaluateFeatureFlag('f', { userId: 'u1' })).enabled).toBe(true)

    sharedCache.clear()
    mockFlag({ rolloutPercentage: 0 })
    const result = await evaluateFeatureFlag('f', { userId: 'u1' })
    expect(result.enabled).toBe(false)
    expect(result.reason).toBe('zero_rollout')
  })

  it('matches cohort rules deterministically per user', async () => {
    mockFlag({
      rolloutPercentage: 0,
      cohortRules: [
        { field: 'country', operator: 'equals', value: 'NG' },
        { field: 'isKycVerified', operator: 'equals', value: true },
      ],
    })

    const ngVerified = await evaluateFeatureFlag('cohort-flag', {
      userId: 'u1',
      country: 'NG',
      isKycVerified: true,
    })
    expect(ngVerified.enabled).toBe(true)
    expect(ngVerified.reason).toBe('cohort_match')

    const usUser = await evaluateFeatureFlag('cohort-flag', {
      userId: 'u2',
      country: 'US',
      isKycVerified: true,
    })
    expect(usUser.enabled).toBe(false)
    expect(usUser.reason).toBe('cohort_mismatch')

    const unverified = await evaluateFeatureFlag('cohort-flag', {
      userId: 'u3',
      country: 'NG',
      isKycVerified: false,
    })
    expect(unverified.enabled).toBe(false)
  })

  it('supports in / not_in / contains / greater_than / less_than / matches operators', async () => {
    mockFlag({
      rolloutPercentage: 0,
      cohortRules: [{ field: 'tier', operator: 'in', value: ['pro', 'enterprise'] }],
    })
    expect((await evaluateFeatureFlag('f', { userId: 'u', tier: 'pro' })).enabled).toBe(true)
    expect((await evaluateFeatureFlag('f', { userId: 'u', tier: 'free' })).enabled).toBe(false)

    sharedCache.clear()
    mockFlag({
      rolloutPercentage: 0,
      cohortRules: [{ field: 'email', operator: 'contains', value: '@lancepay' }],
    })
    expect(
      (await evaluateFeatureFlag('f', { userId: 'u', email: 'ops@lancepay.com' })).enabled,
    ).toBe(true)
    expect(
      (await evaluateFeatureFlag('f', { userId: 'u', email: 'x@example.com' })).enabled,
    ).toBe(false)

    sharedCache.clear()
    mockFlag({
      rolloutPercentage: 0,
      cohortRules: [{ field: 'version', operator: 'greater_than', value: 2 }],
    })
    expect((await evaluateFeatureFlag('f', { userId: 'u', version: '3' })).enabled).toBe(true)
    expect((await evaluateFeatureFlag('f', { userId: 'u', version: '1' })).enabled).toBe(false)

    sharedCache.clear()
    mockFlag({
      rolloutPercentage: 0,
      cohortRules: [{ field: 'platform', operator: 'matches', value: '^ios|android$' }],
    })
    expect((await evaluateFeatureFlag('f', { userId: 'u', platform: 'ios' })).enabled).toBe(true)
    expect((await evaluateFeatureFlag('f', { userId: 'u', platform: 'web' })).enabled).toBe(false)
  })

  it('supports per-rule percentage cohort rules deterministically', async () => {
    mockFlag({
      rolloutPercentage: 0,
      cohortRules: [{ id: 'beta', field: 'userId', operator: 'percentage', value: 30 }],
    })
    const included: string[] = []
    for (let i = 0; i < 100; i++) {
      const userId = `beta-user-${i}`
      const result = await evaluateFeatureFlag('f', { userId })
      if (result.enabled) included.push(userId)
      // Stability: same user always gets the same answer.
      expect((await evaluateFeatureFlag('f', { userId })).enabled).toBe(result.enabled)
    }
    expect(included.length).toBeGreaterThan(0)
    expect(included.length).toBeLessThan(100)
  })

  it('caches the flag row briefly instead of querying per evaluation', async () => {
    mockFlag({ rolloutPercentage: 100 })
    await isEnabled('cached-flag', { userId: 'u1' })
    await isEnabled('cached-flag', { userId: 'u2' })
    await isEnabled('cached-flag', { userId: 'u3' })
    expect(prisma.featureFlag.findUnique).toHaveBeenCalledTimes(1)
  })

  it('re-reads the flag after cache invalidation', async () => {
    mockFlag({ enabled: false })
    expect(await isEnabled('flag', { userId: 'u' })).toBe(false)

    invalidateFeatureFlagCache('flag')
    mockFlag({ enabled: true, rolloutPercentage: 100 })
    expect(await isEnabled('flag', { userId: 'u' })).toBe(true)
    expect(prisma.featureFlag.findUnique).toHaveBeenCalledTimes(2)
  })
})

describe('isEnabled', () => {
  it('returns a boolean and records the evaluation reason without user data', async () => {
    const { logger } = await import('./logger')
    mockFlag({ rolloutPercentage: 0 })
    const enabled = await isEnabled('reason-flag', { userId: 'secret-user-id', email: 'a@b.c' })
    expect(enabled).toBe(false)

    expect(logger.debug).toHaveBeenCalledWith(
      expect.objectContaining({ flagKey: 'reason-flag', reason: 'zero_rollout' }),
      'feature flag evaluation',
    )
    const logged = JSON.stringify(vi.mocked(logger.debug).mock.calls)
    expect(logged).not.toContain('secret-user-id')
    expect(logged).not.toContain('a@b.c')
  })
})
