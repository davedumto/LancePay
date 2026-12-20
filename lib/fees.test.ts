import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import feesConfig from './fees.config.json'
import {
  PROVIDER_FEES,
  quoteFees,
} from './fees'
import {
  PLATFORM_FEE_RATE,
  WITHDRAWAL_FEE_RATE,
  parseFeeRate,
  platformFeeFor,
  withdrawalFeeFor,
  reportFeeTotals,
  MAX_REPORT_FEE_RATE,
} from './fee-rates'

const ROOT = process.cwd()

describe('fees.config.json single source of truth', () => {
  it('exposes the documented provider fee constants', () => {
    expect(PROVIDER_FEES.onRamp).toEqual({
      percentageFee: 0.035,
      fixedFeeUsd: 0.5,
    })
    expect(PROVIDER_FEES.offRamp).toEqual({
      percentageFee: 0.015,
      fixedFeeUsd: 0.25,
    })
  })

  it('matches the JSON config exactly (no drift between modules)', () => {
    expect(PROVIDER_FEES.onRamp.percentageFee).toBe(feesConfig.onRamp.percentageFee)
    expect(PROVIDER_FEES.onRamp.fixedFeeUsd).toBe(feesConfig.onRamp.fixedFeeUsd)
    expect(PROVIDER_FEES.offRamp.percentageFee).toBe(feesConfig.offRamp.percentageFee)
    expect(PROVIDER_FEES.offRamp.fixedFeeUsd).toBe(feesConfig.offRamp.fixedFeeUsd)
    expect(feesConfig.platformFeeRate).toBe(0.005)
    expect(feesConfig.withdrawalFeeRate).toBe(0.005)
  })

  it('scripts consume the shared config instead of redeclaring constants', () => {
    for (const script of ['scripts/test-fee-quote.js', 'scripts/test-p-and-l.js']) {
      const src = readFileSync(resolve(ROOT, script), 'utf8')
      expect(src).toContain('fees.config.json')
      expect(src).not.toMatch(/percentageFee:\s*0\.035/)
      expect(src).not.toMatch(/PLATFORM_FEE_RATE\s*=\s*0\.005/)
    }
  })
})

describe('quoteFees', () => {
  // Worked example documented in docs/FEE_QUOTE_API.md ($100 at NGN 1,600/USD).
  it('reproduces the documented example quote exactly', () => {
    const quote = quoteFees({ usdAmount: 100, exchangeRateNgnPerUsd: 1600 })
    expect(quote.netUsdcValue).toBe(94.31)
    expect(quote.finalNgnValue).toBe(150895.98)
    expect(quote.feeBreakdown).toEqual({ onRamp: 4, network: 0, offRamp: 1.69 })
    expect(quote.effectiveRate).toBe(1508.96)
  })

  it('fee breakdown accounts for the full USD input', () => {
    const quote = quoteFees({ usdAmount: 250, exchangeRateNgnPerUsd: 1600 })
    const totalFees =
      quote.feeBreakdown.onRamp +
      quote.feeBreakdown.network +
      quote.feeBreakdown.offRamp
    // on-ramp + off-ramp + network ≈ usdAmount - netUsdcValue (rounding aside)
    expect(250 - quote.netUsdcValue).toBeCloseTo(totalFees, 1)
    expect(quote.finalNgnValue).toBeCloseTo(quote.netUsdcValue * 1600, 0)
  })

  it('honors a custom network fee', () => {
    const quote = quoteFees({
      usdAmount: 100,
      exchangeRateNgnPerUsd: 1600,
      networkFeeUsd: 0.01,
    })
    expect(quote.feeBreakdown.network).toBe(0.01)
    expect(quote.netUsdcValue).toBeLessThan(94.31)
  })

  it('scales provider percentages for large amounts', () => {
    const quote = quoteFees({ usdAmount: 10000, exchangeRateNgnPerUsd: 1600 })
    expect(quote.feeBreakdown.onRamp).toBe(350.5)
    expect(quote.feeBreakdown.offRamp).toBe(144.99)
    expect(quote.effectiveRate).toBeGreaterThan(1500)
    expect(quote.effectiveRate).toBeLessThan(1600)
  })
})

describe('report fee estimates (lib/fee-rates)', () => {
  it('computes per-transaction fees from the shared config defaults', () => {
    expect(platformFeeFor(1000)).toBe(5)
    expect(withdrawalFeeFor(500)).toBe(2.5)
    // Defaults come from fees.config.json, not hardcoded literals.
    expect(PLATFORM_FEE_RATE).toBe(feesConfig.platformFeeRate)
    expect(WITHDRAWAL_FEE_RATE).toBe(feesConfig.withdrawalFeeRate)
  })

  it('totals a sample ledger consistently with recorded amounts', () => {
    // Sample ledger: income $1000 + $500, withdrawals $300 + $200.
    const income = [1000, 500]
    const withdrawals = [300, 200]
    const totals = reportFeeTotals(income, withdrawals)

    const expectedPlatform =
      income.reduce((s, a) => s + platformFeeFor(a), 0)
    const expectedWithdrawal =
      withdrawals.reduce((s, a) => s + withdrawalFeeFor(a), 0)
    expect(totals.platformFees).toBeCloseTo(expectedPlatform, 2)
    expect(totals.withdrawalFees).toBeCloseTo(expectedWithdrawal, 2)
    expect(totals.platformFees).toBe(7.5)
    expect(totals.withdrawalFees).toBe(2.5)
  })

  it('returns zero totals for an empty ledger', () => {
    expect(reportFeeTotals([], [])).toEqual({ platformFees: 0, withdrawalFees: 0 })
  })

  it('keeps report estimates distinct from provider quote fees', () => {
    // Regression guard for #2114: the 0.5% platform margin and the provider
    // on/off-ramp percentages are different fee families.
    expect(PLATFORM_FEE_RATE).not.toBe(PROVIDER_FEES.onRamp.percentageFee)
    expect(WITHDRAWAL_FEE_RATE).not.toBe(PROVIDER_FEES.offRamp.percentageFee)
  })

  it('Transaction rows record no fee columns, so estimates are required', () => {
    // Pins the #2114 decision: until fee columns exist on Transaction, the
    // report must estimate from shared constants rather than read actuals.
    const schema = readFileSync(resolve(ROOT, 'prisma/schema.prisma'), 'utf8')
    const match = schema.match(/model Transaction \{([\s\S]*?)\n\}/)
    expect(match).not.toBeNull()
    expect(match![1]).not.toMatch(/fee/i)
  })
})

describe('parseFeeRate', () => {
  it('parses plain and percent-suffixed values', () => {
    expect(parseFeeRate('0.02', 0.005)).toBe(0.02)
    expect(parseFeeRate('2%', 0.005)).toBeCloseTo(0.02)
  })

  it('falls back on missing, invalid, or out-of-range values', () => {
    expect(parseFeeRate(undefined, 0.005)).toBe(0.005)
    expect(parseFeeRate('abc', 0.005)).toBe(0.005)
    expect(parseFeeRate('-1', 0.005)).toBe(0.005)
    expect(parseFeeRate(String(MAX_REPORT_FEE_RATE + 0.1), 0.005)).toBe(0.005)
    expect(parseFeeRate(String(MAX_REPORT_FEE_RATE), 0.005)).toBe(MAX_REPORT_FEE_RATE)
  })
})
