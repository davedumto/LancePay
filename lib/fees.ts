import feesConfig from './fees.config.json'

// Single source of truth for every fee constant in the codebase.
//
// Two distinct fee families live here — do not conflate them:
//
// 1. PROVIDER fees (what MoonPay/Transak charge on card top-ups and what
//    Yellow Card charges on bank off-ramps, plus the Stellar network fee).
//    These are passed through to the user and quoted end-to-end by
//    quoteFees() below. Documented in docs/FEE_QUOTE_API.md.
//
// 2. PLATFORM fees (LancePay's own margin). Transaction rows do not record
//    fee columns today, so the P&L report (docs/FINANCE_PL_API.md) estimates
//    them from PLATFORM_FEE_RATE / WITHDRAWAL_FEE_RATE. These estimates are
//    NOT the same numbers as the provider fees — see docs/FEES.md.
//
// Anything that needs a fee number must import from this module (or
// lib/fee-rates.ts, which re-exports the report rates). Never redeclare a
// fee constant in a route, script, or doc example.

export const PROVIDER_FEES = {
  onRamp: {
    percentageFee: feesConfig.onRamp.percentageFee,
    fixedFeeUsd: feesConfig.onRamp.fixedFeeUsd,
  },
  offRamp: {
    percentageFee: feesConfig.offRamp.percentageFee,
    fixedFeeUsd: feesConfig.offRamp.fixedFeeUsd,
  },
  /** Fallback Stellar network fee in USD when Horizon is unreachable. */
  defaultNetworkFeeUsd: feesConfig.defaultNetworkFeeUsd,
} as const

export interface FeeQuoteInput {
  /** Amount the user sends, in USD. */
  usdAmount: number
  /** NGN per USD exchange rate used for the final conversion. */
  exchangeRateNgnPerUsd: number
  /** Stellar network fee in USD (defaults to the configured fallback). */
  networkFeeUsd?: number
}

export interface FeeBreakdown {
  /** Provider on-ramp fee in USD (percentage + fixed). */
  onRamp: number
  /** Stellar network fee in USD. */
  network: number
  /** Provider off-ramp fee in USD (percentage + fixed). */
  offRamp: number
}

export interface FeeQuote {
  usdAmount: number
  /** Final USDC after all fees, before NGN conversion. */
  netUsdcValue: number
  /** Final NGN the user receives after all fees and conversion. */
  finalNgnValue: number
  feeBreakdown: FeeBreakdown
  /** NGN received per USD sent, after all fees. */
  effectiveRate: number
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100
}

/**
 * End-to-end provider fee quote: USD in -> USDC -> NGN out.
 * This is the function the documented example in docs/FEE_QUOTE_API.md is
 * generated from; tests pin the documented numbers to its output.
 */
export function quoteFees(input: FeeQuoteInput): FeeQuote {
  const { usdAmount, exchangeRateNgnPerUsd } = input
  const networkFeeUsd = input.networkFeeUsd ?? PROVIDER_FEES.defaultNetworkFeeUsd

  const onRampFee =
    usdAmount * PROVIDER_FEES.onRamp.percentageFee +
    PROVIDER_FEES.onRamp.fixedFeeUsd
  const netUsdc = usdAmount - onRampFee - networkFeeUsd
  const offRampFee =
    netUsdc * PROVIDER_FEES.offRamp.percentageFee +
    PROVIDER_FEES.offRamp.fixedFeeUsd
  const finalUsdc = netUsdc - offRampFee
  const finalNgnValue = finalUsdc * exchangeRateNgnPerUsd

  return {
    usdAmount,
    netUsdcValue: round2(finalUsdc),
    finalNgnValue: round2(finalNgnValue),
    feeBreakdown: {
      onRamp: round2(onRampFee),
      network: round2(networkFeeUsd),
      offRamp: round2(offRampFee),
    },
    effectiveRate: round2(finalNgnValue / usdAmount),
  }
}
