import { prisma } from '@/lib/db'

export const SUPPORTED_TRIAL_BALANCE_CURRENCIES = ['USDC', 'NGN'] as const
export type TrialBalanceCurrency = (typeof SUPPORTED_TRIAL_BALANCE_CURRENCIES)[number]

const TOLERANCE = 0.01

export interface TrialBalanceLine {
  account: string
  debits: number
  credits: number
  balance: number
  discrepancy: boolean
}

export interface TrialBalanceRateSource {
  source: string
  capturedAt: Date
  inverted: boolean
}

export interface TrialBalanceResult {
  asOf: Date
  reportingCurrency: TrialBalanceCurrency
  rateSource: TrialBalanceRateSource | null
  lines: TrialBalanceLine[]
  discrepancies: string[]
  totalDebits: number
  totalCredits: number
  balanced: boolean
}

export type ComputeTrialBalanceResult =
  | { ok: true; result: TrialBalanceResult }
  | { ok: false; error: string }

/**
 * Computes a user's multi-currency trial balance as of a given instant by
 * aggregating JournalEntry rows and converting any foreign-currency entries
 * at the most recent FX rate captured on or before `asOf`. This is the
 * single live-computation path shared by the on-demand route and the daily
 * snapshot cron job — see lib/trial-balance-snapshot.ts for the
 * snapshot-or-recompute wrapper most callers should use instead of this
 * directly.
 */
export async function computeTrialBalanceLive(
  userId: string,
  reportingCurrency: TrialBalanceCurrency,
  asOf: Date,
): Promise<ComputeTrialBalanceResult> {
  const entries = await prisma.journalEntry.findMany({
    where: { userId, currency: { in: [...SUPPORTED_TRIAL_BALANCE_CURRENCIES] }, date: { lte: asOf } },
    select: { debitAccount: true, creditAccount: true, amount: true, currency: true },
  })

  const foreignCurrency = reportingCurrency === 'USDC' ? 'NGN' : 'USDC'
  const needsRate = entries.some((entry) => entry.currency === foreignCurrency)
  let snapshot: { source: string; capturedAt: Date; rate: unknown } | null = null
  let rate = 1
  let inverted = false

  if (needsRate) {
    snapshot = await prisma.fxRateSnapshot.findFirst({
      where: { fromCurrency: foreignCurrency, toCurrency: reportingCurrency, capturedAt: { lte: asOf } },
      orderBy: { capturedAt: 'desc' },
    })
    if (!snapshot) {
      snapshot = await prisma.fxRateSnapshot.findFirst({
        where: { fromCurrency: reportingCurrency, toCurrency: foreignCurrency, capturedAt: { lte: asOf } },
        orderBy: { capturedAt: 'desc' },
      })
      inverted = Boolean(snapshot)
    }
    if (!snapshot || Number(snapshot.rate) <= 0) {
      return { ok: false, error: `No exchange rate available as of ${asOf.toISOString()}` }
    }
    rate = inverted ? 1 / Number(snapshot.rate) : Number(snapshot.rate)
  }

  const accounts: Record<string, { debits: number; credits: number }> = {}
  for (const entry of entries) {
    const amount = Number(entry.amount) * (entry.currency === reportingCurrency ? 1 : rate)
    accounts[entry.debitAccount] ||= { debits: 0, credits: 0 }
    accounts[entry.creditAccount] ||= { debits: 0, credits: 0 }
    accounts[entry.debitAccount].debits += amount
    accounts[entry.creditAccount].credits += amount
  }

  const lines: TrialBalanceLine[] = Object.entries(accounts).map(([account, totals]) => {
    const balance = totals.debits - totals.credits
    return { account, ...totals, balance, discrepancy: Math.abs(balance) >= TOLERANCE }
  })
  const totalDebits = lines.reduce((sum, line) => sum + line.debits, 0)
  const totalCredits = lines.reduce((sum, line) => sum + line.credits, 0)

  return {
    ok: true,
    result: {
      asOf,
      reportingCurrency,
      rateSource: snapshot ? { source: snapshot.source, capturedAt: snapshot.capturedAt, inverted } : null,
      lines,
      discrepancies: lines.filter((line) => line.discrepancy).map((line) => line.account),
      totalDebits,
      totalCredits,
      balanced: Math.abs(totalDebits - totalCredits) < TOLERANCE,
    },
  }
}
