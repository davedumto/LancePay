import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  assertWithinWithdrawalLimits,
  getDailyWithdrawalTotal,
  withdrawalLimitsFromEnv,
  WithdrawalLimitError,
  DEFAULT_WITHDRAWAL_LIMITS,
} from '@/lib/withdrawal-limits'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('withdrawalLimitsFromEnv', () => {
  it('uses defaults when env vars are unset', () => {
    expect(withdrawalLimitsFromEnv({} as NodeJS.ProcessEnv)).toEqual(DEFAULT_WITHDRAWAL_LIMITS)
  })

  it('reads overrides from env', () => {
    const limits = withdrawalLimitsFromEnv({
      WITHDRAWAL_MAX_PER_TRANSACTION_USDC: '500',
      WITHDRAWAL_MAX_PER_DAY_USDC: '2000',
    } as NodeJS.ProcessEnv)
    expect(limits).toEqual({ maxPerTransactionUsdc: 500, maxPerDayUsdc: 2000 })
  })

  it('ignores invalid values', () => {
    const limits = withdrawalLimitsFromEnv({
      WITHDRAWAL_MAX_PER_TRANSACTION_USDC: '-5',
      WITHDRAWAL_MAX_PER_DAY_USDC: 'abc',
    } as NodeJS.ProcessEnv)
    expect(limits).toEqual(DEFAULT_WITHDRAWAL_LIMITS)
  })
})

describe('assertWithinWithdrawalLimits', () => {
  const limits = { maxPerTransactionUsdc: 1000, maxPerDayUsdc: 5000 }

  it('passes within both limits', () => {
    expect(() =>
      assertWithinWithdrawalLimits({ amountUsdc: 400, dailyUsedUsdc: 2000, limits }),
    ).not.toThrow()
  })

  it('rejects an amount over the per-transaction cap', () => {
    try {
      assertWithinWithdrawalLimits({ amountUsdc: 1500, dailyUsedUsdc: 0, limits })
      expect.unreachable()
    } catch (error) {
      expect(error).toBeInstanceOf(WithdrawalLimitError)
      expect((error as WithdrawalLimitError).limit).toBe('per_transaction')
      expect((error as WithdrawalLimitError).code).toBe('WITHDRAWAL_LIMIT_EXCEEDED')
    }
  })

  it('rejects when the daily total would be exceeded', () => {
    try {
      assertWithinWithdrawalLimits({ amountUsdc: 500, dailyUsedUsdc: 4800, limits })
      expect.unreachable()
    } catch (error) {
      expect(error).toBeInstanceOf(WithdrawalLimitError)
      expect((error as WithdrawalLimitError).limit).toBe('per_day')
    }
  })

  it('counts exactly-at-limit amounts as allowed', () => {
    expect(() =>
      assertWithinWithdrawalLimits({ amountUsdc: 1000, dailyUsedUsdc: 4000, limits }),
    ).not.toThrow()
  })
})

describe('getDailyWithdrawalTotal', () => {
  it('sums counted withdrawals since UTC midnight', async () => {
    const aggregate = vi.fn(async () => ({ _sum: { amount: 1234.5 } }))
    const prisma = { transaction: { aggregate } }

    const total = await getDailyWithdrawalTotal(prisma as any, 'user-1', new Date('2026-01-15T12:00:00Z'))

    expect(total).toBe(1234.5)
    const args = aggregate.mock.calls[0][0] as any
    expect(args.where.userId).toBe('user-1')
    expect(args.where.type).toBe('withdrawal')
    expect(args.where.createdAt.gte.toISOString()).toBe('2026-01-15T00:00:00.000Z')
    expect(args._sum).toEqual({ amount: true })
  })

  it('returns 0 when aggregate is unavailable (e.g. older prisma mocks)', async () => {
    await expect(getDailyWithdrawalTotal({ transaction: {} } as any, 'u')).resolves.toBe(0)
    await expect(getDailyWithdrawalTotal({} as any, 'u')).resolves.toBe(0)
  })

  it('treats a null sum as zero', async () => {
    const prisma = { transaction: { aggregate: vi.fn(async () => ({ _sum: null })) } }
    await expect(getDailyWithdrawalTotal(prisma as any, 'u')).resolves.toBe(0)
  })
})
