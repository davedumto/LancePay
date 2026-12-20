import feesConfig from './fees.config.json'

// Report fee-rate defaults come from lib/fees.config.json — the single
// source of truth shared with the fee quote constants (see lib/fees.ts and
// docs/FEES.md). These are ESTIMATES used by the P&L report because
// Transaction rows do not record fee columns; they are platform-margin
// estimates, not the provider fees quoted by quoteFees().
export const MAX_REPORT_FEE_RATE = 0.2

export function parseFeeRate(value: string | undefined, fallback: number): number {
  if (!value) return fallback

  const normalized = value.trim().endsWith('%')
    ? Number.parseFloat(value) / 100
    : Number.parseFloat(value)
  if (!Number.isFinite(normalized) || normalized < 0 || normalized > MAX_REPORT_FEE_RATE) return fallback

  return normalized
}

/**
 * Centralized report fee rates.
 *
 * These defaults preserve current behavior and can be overridden at runtime via env vars.
 */
export const PLATFORM_FEE_RATE = parseFeeRate(
  process.env.REPORT_PLATFORM_FEE_RATE,
  feesConfig.platformFeeRate,
)
export const WITHDRAWAL_FEE_RATE = parseFeeRate(
  process.env.REPORT_WITHDRAWAL_FEE_RATE,
  feesConfig.withdrawalFeeRate,
)

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100
}

/** Estimated platform fee for one income amount (P&L report). */
export function platformFeeFor(amount: number): number {
  return round2(amount * PLATFORM_FEE_RATE)
}

/** Estimated withdrawal fee for one withdrawal amount (P&L report). */
export function withdrawalFeeFor(amount: number): number {
  return round2(amount * WITHDRAWAL_FEE_RATE)
}

export interface ReportFeeTotals {
  platformFees: number
  withdrawalFees: number
}

/**
 * Totals the P&L report shows for a sample ledger. Because Transaction rows
 * record no fee columns, these are estimates derived from the shared rates —
 * see docs/FEES.md for why they differ from the provider quote fees.
 */
export function reportFeeTotals(
  incomeAmounts: number[],
  withdrawalAmounts: number[],
): ReportFeeTotals {
  return {
    platformFees: round2(
      incomeAmounts.reduce((sum, amount) => sum + platformFeeFor(amount), 0),
    ),
    withdrawalFees: round2(
      withdrawalAmounts.reduce((sum, amount) => sum + withdrawalFeeFor(amount), 0),
    ),
  }
}
