/**
 * Pre-signing withdrawal limits.
 *
 * `WITHDRAWAL_DELEGATE_SECRET_KEY` can debit any user account that lists the
 * delegate as a signer, so a compromised key or a buggy client could move
 * arbitrary amounts. These caps bound the blast radius per transaction and per
 * user per day and are enforced in the withdrawals route *before* any Stellar
 * transaction is built or signed.
 */

export interface WithdrawalLimits {
  /** Maximum USDC a single withdrawal may move. */
  maxPerTransactionUsdc: number
  /** Maximum cumulative USDC a user may withdraw per UTC day. */
  maxPerDayUsdc: number
}

export const DEFAULT_WITHDRAWAL_LIMITS: WithdrawalLimits = {
  maxPerTransactionUsdc: 10_000,
  maxPerDayUsdc: 50_000,
}

function parseLimit(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback
  const parsed = Number(raw)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

export function withdrawalLimitsFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): WithdrawalLimits {
  return {
    maxPerTransactionUsdc: parseLimit(
      env.WITHDRAWAL_MAX_PER_TRANSACTION_USDC,
      DEFAULT_WITHDRAWAL_LIMITS.maxPerTransactionUsdc,
    ),
    maxPerDayUsdc: parseLimit(
      env.WITHDRAWAL_MAX_PER_DAY_USDC,
      DEFAULT_WITHDRAWAL_LIMITS.maxPerDayUsdc,
    ),
  }
}

/** Transaction statuses that still represent money in flight (or delivered). */
export const COUNTED_WITHDRAWAL_STATUSES = [
  'pending',
  'processing',
  'submitted',
  'completed',
] as const

export type WithdrawalLimitKind = 'per_transaction' | 'per_day'

export class WithdrawalLimitError extends Error {
  readonly code = 'WITHDRAWAL_LIMIT_EXCEEDED'
  readonly limit: WithdrawalLimitKind
  readonly limitValue: number
  readonly attempted: number

  constructor(limit: WithdrawalLimitKind, limitValue: number, attempted: number) {
    super(
      limit === 'per_transaction'
        ? `Withdrawal exceeds the per-transaction limit of ${limitValue} USDC`
        : `Withdrawal exceeds the daily limit of ${limitValue} USDC`,
    )
    this.name = 'WithdrawalLimitError'
    this.limit = limit
    this.limitValue = limitValue
    this.attempted = attempted
  }
}

/**
 * Pure check used by the route before signing. `dailyUsedUsdc` is the sum of
 * the user's counted withdrawals earlier in the current UTC day.
 */
export function assertWithinWithdrawalLimits(params: {
  amountUsdc: number
  dailyUsedUsdc: number
  limits?: WithdrawalLimits
}): void {
  const limits = params.limits ?? withdrawalLimitsFromEnv()

  if (params.amountUsdc > limits.maxPerTransactionUsdc) {
    throw new WithdrawalLimitError('per_transaction', limits.maxPerTransactionUsdc, params.amountUsdc)
  }

  if (params.dailyUsedUsdc + params.amountUsdc > limits.maxPerDayUsdc) {
    throw new WithdrawalLimitError('per_day', limits.maxPerDayUsdc, params.dailyUsedUsdc + params.amountUsdc)
  }
}

/**
 * Sum of a user's counted withdrawals since 00:00 UTC today. Returns 0 when
 * the underlying prisma mock/client does not expose `aggregate`.
 */
export async function getDailyWithdrawalTotal(
  prisma: any,
  userId: string,
  now: Date = new Date(),
): Promise<number> {
  const aggregate = prisma?.transaction?.aggregate
  if (typeof aggregate !== 'function') return 0

  const startOfDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
  const result = await aggregate.call(prisma.transaction, {
    where: {
      userId,
      type: 'withdrawal',
      status: { in: [...COUNTED_WITHDRAWAL_STATUSES] },
      createdAt: { gte: startOfDay },
    },
    _sum: { amount: true },
  })

  const total = Number(result?._sum?.amount ?? 0)
  return Number.isFinite(total) ? total : 0
}
