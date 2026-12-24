import { beforeEach, describe, expect, it } from 'vitest'
import {
  assertWithinWithdrawalLimits,
  convertToUsdc,
  DEFAULT_WITHDRAWAL_LIMITS,
  getDailyWithdrawalTotal,
  WITHDRAWAL_LIMITS_BY_TIER,
  WithdrawalLimitError,
  withdrawalLimitsForTier,
  withdrawalLimitsFromEnv,
} from './withdrawal-limits'

describe('withdrawalLimitsFromEnv', () => {
  it('returns the documented defaults with no env overrides', () => {
    expect(withdrawalLimitsFromEnv({})).toEqual(DEFAULT_WITHDRAWAL_LIMITS)
  })

  it('honors explicit per-transaction and per-day overrides', () => {
    expect(
      withdrawalLimitsFromEnv({
        WITHDRAWAL_MAX_PER_TRANSACTION_USDC: '2500',
        WITHDRAWAL_MAX_PER_DAY_USDC: '9000',
      }),
    ).toEqual({ maxPerTransactionUsdc: 2500, maxPerDayUsdc: 9000 })
  })

  it('falls back to defaults for a non-numeric or non-positive override', () => {
    expect(withdrawalLimitsFromEnv({ WITHDRAWAL_MAX_PER_TRANSACTION_USDC: 'not-a-number' })).toEqual(
      DEFAULT_WITHDRAWAL_LIMITS,
    )
    expect(withdrawalLimitsFromEnv({ WITHDRAWAL_MAX_PER_DAY_USDC: '-100' })).toEqual(DEFAULT_WITHDRAWAL_LIMITS)
    expect(withdrawalLimitsFromEnv({ WITHDRAWAL_MAX_PER_DAY_USDC: '0' })).toEqual(DEFAULT_WITHDRAWAL_LIMITS)
  })
})

describe('withdrawalLimitsForTier — tier boundaries', () => {
  it('returns the documented basic-tier defaults', () => {
    expect(withdrawalLimitsForTier('basic', {})).toEqual(WITHDRAWAL_LIMITS_BY_TIER.basic)
  })

  it('returns the documented enhanced-tier defaults', () => {
    expect(withdrawalLimitsForTier('enhanced', {})).toEqual(WITHDRAWAL_LIMITS_BY_TIER.enhanced)
  })

  it('basic tier limits are strictly lower than enhanced tier limits', () => {
    expect(WITHDRAWAL_LIMITS_BY_TIER.basic.maxPerTransactionUsdc).toBeLessThan(
      WITHDRAWAL_LIMITS_BY_TIER.enhanced.maxPerTransactionUsdc,
    )
    expect(WITHDRAWAL_LIMITS_BY_TIER.basic.maxPerDayUsdc).toBeLessThan(
      WITHDRAWAL_LIMITS_BY_TIER.enhanced.maxPerDayUsdc,
    )
  })

  it('honors a basic-tier-specific env override without affecting enhanced', () => {
    const env = { WITHDRAWAL_BASIC_MAX_PER_TRANSACTION_USDC: '500' }
    expect(withdrawalLimitsForTier('basic', env).maxPerTransactionUsdc).toBe(500)
    expect(withdrawalLimitsForTier('enhanced', env)).toEqual(WITHDRAWAL_LIMITS_BY_TIER.enhanced)
  })

  it('honors an enhanced-tier-specific env override without affecting basic', () => {
    const env = { WITHDRAWAL_ENHANCED_MAX_PER_DAY_USDC: '75000' }
    expect(withdrawalLimitsForTier('enhanced', env).maxPerDayUsdc).toBe(75000)
    expect(withdrawalLimitsForTier('basic', env)).toEqual(WITHDRAWAL_LIMITS_BY_TIER.basic)
  })

  it('falls back to the tier-less global limits for an unrecognized tier, not the most permissive tier', () => {
    expect(withdrawalLimitsForTier('nonexistent-tier', {})).toEqual(DEFAULT_WITHDRAWAL_LIMITS)
    expect(withdrawalLimitsForTier(null, {})).toEqual(DEFAULT_WITHDRAWAL_LIMITS)
    expect(withdrawalLimitsForTier(undefined, {})).toEqual(DEFAULT_WITHDRAWAL_LIMITS)
  })
})

describe('convertToUsdc — currency conversion into the limit unit', () => {
  it('is a no-op for USDC itself (rate of 1)', () => {
    expect(convertToUsdc(500, 1)).toBe(500)
  })

  it('converts a foreign-currency amount using a direct USDC-per-unit rate', () => {
    // e.g. 1 NGN is worth 0.000625 USDC
    expect(convertToUsdc(160_000, 0.000625)).toBe(100)
  })

  it('converts using an inverted rate (1 / rate) the same way callers already do for FX elsewhere', () => {
    const ngnPerUsdc = 1600
    const rateUsdcPerUnit = 1 / ngnPerUsdc
    expect(convertToUsdc(1600, rateUsdcPerUnit)).toBeCloseTo(1, 10)
  })
})

describe('assertWithinWithdrawalLimits', () => {
  it('passes for an amount under both limits', () => {
    expect(() =>
      assertWithinWithdrawalLimits({ amountUsdc: 100, dailyUsedUsdc: 0, limits: WITHDRAWAL_LIMITS_BY_TIER.basic }),
    ).not.toThrow()
  })

  it('throws per_transaction at the exact per-transaction boundary + 0.01', () => {
    const limits = WITHDRAWAL_LIMITS_BY_TIER.basic
    expect(() =>
      assertWithinWithdrawalLimits({ amountUsdc: limits.maxPerTransactionUsdc, dailyUsedUsdc: 0, limits }),
    ).not.toThrow()

    try {
      assertWithinWithdrawalLimits({ amountUsdc: limits.maxPerTransactionUsdc + 0.01, dailyUsedUsdc: 0, limits })
      expect.fail('expected WithdrawalLimitError')
    } catch (error) {
      expect(error).toBeInstanceOf(WithdrawalLimitError)
      expect((error as WithdrawalLimitError).limit).toBe('per_transaction')
    }
  })

  it('throws per_day when the daily total plus this withdrawal exceeds the day limit, even under the per-transaction cap', () => {
    const limits = WITHDRAWAL_LIMITS_BY_TIER.basic // maxPerTransactionUsdc 1000, maxPerDayUsdc 5000
    expect(() =>
      assertWithinWithdrawalLimits({ amountUsdc: 900, dailyUsedUsdc: 4200, limits }),
    ).not.toThrow()

    try {
      assertWithinWithdrawalLimits({ amountUsdc: 900, dailyUsedUsdc: 4200.01, limits })
      expect.fail('expected WithdrawalLimitError')
    } catch (error) {
      expect(error).toBeInstanceOf(WithdrawalLimitError)
      expect((error as WithdrawalLimitError).limit).toBe('per_day')
    }
  })

  it('enforces distinct limits per tier for the same amount', () => {
    const amountUsdc = 2_000 // over basic's per-transaction cap, under enhanced's

    expect(() =>
      assertWithinWithdrawalLimits({ amountUsdc, dailyUsedUsdc: 0, limits: WITHDRAWAL_LIMITS_BY_TIER.basic }),
    ).toThrow(WithdrawalLimitError)

    expect(() =>
      assertWithinWithdrawalLimits({ amountUsdc, dailyUsedUsdc: 0, limits: WITHDRAWAL_LIMITS_BY_TIER.enhanced }),
    ).not.toThrow()
  })

  it('enforces the limit on a converted non-USDC amount', () => {
    const amountInNgn = 2_000_000
    const rateUsdcPerUnit = 0.000625 // 2,000,000 NGN -> 1,250 USDC
    const amountUsdc = convertToUsdc(amountInNgn, rateUsdcPerUnit)

    expect(() =>
      assertWithinWithdrawalLimits({ amountUsdc, dailyUsedUsdc: 0, limits: WITHDRAWAL_LIMITS_BY_TIER.basic }),
    ).toThrow(WithdrawalLimitError)
  })
})

describe('getDailyWithdrawalTotal — rolling window reset', () => {
  function fakePrisma(sumToday: number) {
    return {
      transaction: {
        aggregate: async (args: any) => {
          const gte: Date = args.where.createdAt.gte
          // Simulate a backing store that only counts rows created at/after
          // the UTC day boundary the query passed in.
          const isTodayQuery = gte.getUTCHours() === 0 && gte.getUTCMinutes() === 0
          return { _sum: { amount: isTodayQuery ? sumToday : 0 } }
        },
      },
    }
  }

  it('sums only withdrawals from the current UTC day', async () => {
    const prisma = fakePrisma(1234)
    const total = await getDailyWithdrawalTotal(prisma, 'user-1', new Date('2026-06-15T18:00:00Z'))
    expect(total).toBe(1234)
  })

  it('queries the UTC day boundary (00:00 UTC), not a trailing 24h window from "now"', async () => {
    let capturedGte: Date | undefined
    const prisma = {
      transaction: {
        aggregate: async (args: any) => {
          capturedGte = args.where.createdAt.gte
          return { _sum: { amount: 0 } }
        },
      },
    }
    await getDailyWithdrawalTotal(prisma, 'user-1', new Date('2026-06-15T23:59:59Z'))
    expect(capturedGte?.toISOString()).toBe('2026-06-15T00:00:00.000Z')
  })

  it('resets to 0 once the UTC day rolls over, even one second after the prior cutoff', async () => {
    const prismaDay1 = fakePrisma(4800)
    const totalLateOnDay1 = await getDailyWithdrawalTotal(prismaDay1, 'user-1', new Date('2026-06-15T23:59:59Z'))
    expect(totalLateOnDay1).toBe(4800)

    let capturedGte: Date | undefined
    const prismaDay2 = {
      transaction: {
        aggregate: async (args: any) => {
          capturedGte = args.where.createdAt.gte
          return { _sum: { amount: 0 } }
        },
      },
    }
    const totalEarlyOnDay2 = await getDailyWithdrawalTotal(prismaDay2, 'user-1', new Date('2026-06-16T00:00:01Z'))
    expect(totalEarlyOnDay2).toBe(0)
    expect(capturedGte?.toISOString()).toBe('2026-06-16T00:00:00.000Z')
  })

  it('returns 0 when the prisma client/mock has no aggregate method', async () => {
    expect(await getDailyWithdrawalTotal({}, 'user-1')).toBe(0)
    expect(await getDailyWithdrawalTotal(null, 'user-1')).toBe(0)
  })

  it('treats a null/non-finite sum as 0', async () => {
    const prisma = { transaction: { aggregate: async () => ({ _sum: { amount: null } }) } }
    expect(await getDailyWithdrawalTotal(prisma, 'user-1')).toBe(0)
  })
})
