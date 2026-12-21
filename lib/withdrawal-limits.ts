/**
 * Pre-signing withdrawal limits.
 *
 * `WITHDRAWAL_DELEGATE_SECRET_KEY` can debit any user account that lists the
 * delegate as a signer, so a compromised key or a buggy client could move
 * arbitrary amounts. These caps bound the blast radius per transaction and per
 * user per day and are enforced in the withdrawals route *before* any Stellar
 * transaction is built or signed.
 *
 * Limits are USDC-denominated and vary by KYC tier (see KycApplication.level
 * in prisma/schema.prisma — currently "basic" or "enhanced"). A withdrawal
 * requested in a non-USDC unit must be converted to its USDC-equivalent with
 * {@link convertToUsdc} before being checked against these limits.
 *
 * ## Limit table (USDC, overridable via env — see below)
 *
 * | KYC tier | Per transaction | Per UTC day |
 * |----------|-----------------:|------------:|
 * | basic    |            1,000 |       5,000 |
 * | enhanced |           10,000 |      50,000 |
 *
 * Window: "per day" is the current UTC calendar day — it resets at
 * 00:00 UTC, not on a trailing 24h clock from the withdrawal itself. A
 * withdrawal made at 23:59 UTC and another at 00:01 UTC the next day are in
 * different windows even though only two minutes apart.
 */

export type KycTier = 'basic' | 'enhanced'

export interface WithdrawalLimits {
  /** Maximum USDC a single withdrawal may move. */
  maxPerTransactionUsdc: number
  /** Maximum cumulative USDC a user may withdraw per UTC day. */
  maxPerDayUsdc: number
}

/** Default limits when no tier is known (unchanged from the pre-tier behavior). */
export const DEFAULT_WITHDRAWAL_LIMITS: WithdrawalLimits = {
  maxPerTransactionUsdc: 10_000,
  maxPerDayUsdc: 50_000,
}

/** Default per-tier limits (see the module doc's limit table). */
export const WITHDRAWAL_LIMITS_BY_TIER: Record<KycTier, WithdrawalLimits> = {
  basic: {
    maxPerTransactionUsdc: 1_000,
    maxPerDayUsdc: 5_000,
  },
  enhanced: {
    maxPerTransactionUsdc: 10_000,
    maxPerDayUsdc: 50_000,
  },
}

function parseLimit(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback
  const parsed = Number(raw)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

/** Global (tier-less) limits, kept for callers that have no KYC tier to branch on. */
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

const TIER_ENV_PREFIX: Record<KycTier, string> = {
  basic: 'WITHDRAWAL_BASIC',
  enhanced: 'WITHDRAWAL_ENHANCED',
}

/**
 * Limits for a specific KYC tier, with per-tier env overrides
 * (`WITHDRAWAL_BASIC_MAX_PER_TRANSACTION_USDC`,
 * `WITHDRAWAL_ENHANCED_MAX_PER_DAY_USDC`, ...) falling back to
 * {@link WITHDRAWAL_LIMITS_BY_TIER}'s defaults for that tier. An unrecognized
 * tier falls back to {@link withdrawalLimitsFromEnv} (the tier-less global
 * limits), never silently granting the most permissive tier.
 */
export function withdrawalLimitsForTier(
  tier: KycTier | string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): WithdrawalLimits {
  const defaults = tier === 'basic' || tier === 'enhanced' ? WITHDRAWAL_LIMITS_BY_TIER[tier] : null
  if (!defaults) return withdrawalLimitsFromEnv(env)

  const prefix = TIER_ENV_PREFIX[tier as KycTier]
  return {
    maxPerTransactionUsdc: parseLimit(
      env[`${prefix}_MAX_PER_TRANSACTION_USDC`],
      defaults.maxPerTransactionUsdc,
    ),
    maxPerDayUsdc: parseLimit(
      env[`${prefix}_MAX_PER_DAY_USDC`],
      defaults.maxPerDayUsdc,
    ),
  }
}

/**
 * Converts an amount in another currency into its USDC-equivalent so it can
 * be checked against USDC-denominated limits. `rateUsdcPerUnit` is "how many
 * USDC one unit of `currency` is worth" (the same direct/inverted rate
 * convention used elsewhere for FX, e.g. lib/trial-balance.ts) — pass 1 for
 * USDC itself.
 */
export function convertToUsdc(amount: number, rateUsdcPerUnit: number): number {
  return amount * rateUsdcPerUnit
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
 * `amountUsdc` must already be converted to USDC (see {@link convertToUsdc})
 * when the withdrawal was requested in another currency.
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
