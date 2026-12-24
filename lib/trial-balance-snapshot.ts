import { Decimal } from '@prisma/client/runtime/library'
import { prisma } from '@/lib/db'
import {
  computeTrialBalanceLive,
  type ComputeTrialBalanceResult,
  type TrialBalanceCurrency,
  type TrialBalanceResult,
} from '@/lib/trial-balance'

/** Truncates to a UTC day boundary — the granularity snapshots are stored at. */
export function toUtcDateOnly(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
}

/** "Today" (UTC) is never snapshotted: the day isn't finished, so a snapshot taken now would go stale by end of day. */
export function isFinalizedDay(dateOnly: Date, now: Date = new Date()): boolean {
  return dateOnly.getTime() < toUtcDateOnly(now).getTime()
}

function snapshotToResult(snapshot: {
  asOfDate: Date
  reportingCurrency: string
  rateSource: unknown
  lines: unknown
  totalDebits: Decimal
  totalCredits: Decimal
  balanced: boolean
}): TrialBalanceResult {
  return {
    asOf: snapshot.asOfDate,
    reportingCurrency: snapshot.reportingCurrency as TrialBalanceCurrency,
    rateSource: snapshot.rateSource as TrialBalanceResult['rateSource'],
    lines: snapshot.lines as TrialBalanceResult['lines'],
    discrepancies: (snapshot.lines as TrialBalanceResult['lines'])
      .filter((line) => line.discrepancy)
      .map((line) => line.account),
    totalDebits: Number(snapshot.totalDebits),
    totalCredits: Number(snapshot.totalCredits),
    balanced: snapshot.balanced,
  }
}

async function storeSnapshot(userId: string, dateOnly: Date, result: TrialBalanceResult): Promise<void> {
  await prisma.trialBalanceSnapshot.upsert({
    where: {
      userId_reportingCurrency_asOfDate: {
        userId,
        reportingCurrency: result.reportingCurrency,
        asOfDate: dateOnly,
      },
    },
    create: {
      userId,
      reportingCurrency: result.reportingCurrency,
      asOfDate: dateOnly,
      rateSource: result.rateSource as object | undefined,
      lines: result.lines as unknown as object,
      totalDebits: new Decimal(result.totalDebits),
      totalCredits: new Decimal(result.totalCredits),
      balanced: result.balanced,
    },
    update: {
      rateSource: result.rateSource as object | undefined,
      lines: result.lines as unknown as object,
      totalDebits: new Decimal(result.totalDebits),
      totalCredits: new Decimal(result.totalCredits),
      balanced: result.balanced,
    },
  })
}

export interface GetTrialBalanceOptions {
  /** Skip reading (and overwrite) any existing snapshot, recomputing from JournalEntry rows instead. */
  forceRecompute?: boolean
}

/**
 * Serves a trial balance for `asOf`, preferring a stored snapshot for
 * finalized (past) days and falling back to a live computation otherwise:
 *
 * - `asOf` is today or in the future: always computed live (the day isn't
 *   finalized yet, so a snapshot would already be stale).
 * - `asOf` is a past day with a stored snapshot and `forceRecompute` is not
 *   set: served straight from the snapshot, no JournalEntry/FxRateSnapshot
 *   reads at all.
 * - `asOf` is a past day with NO stored snapshot (a gap — the daily cron
 *   missed it, or history predates the snapshot feature) or
 *   `forceRecompute` is set: computed live, then backfilled into the
 *   snapshot table so the next read for that day is fast and stable.
 */
export async function getTrialBalance(
  userId: string,
  reportingCurrency: TrialBalanceCurrency,
  asOf: Date,
  options: GetTrialBalanceOptions = {},
): Promise<ComputeTrialBalanceResult> {
  const dateOnly = toUtcDateOnly(asOf)
  const finalized = isFinalizedDay(dateOnly)

  if (finalized && !options.forceRecompute) {
    const snapshot = await prisma.trialBalanceSnapshot.findUnique({
      where: { userId_reportingCurrency_asOfDate: { userId, reportingCurrency, asOfDate: dateOnly } },
    })
    if (snapshot) {
      return { ok: true, result: snapshotToResult(snapshot) }
    }
  }

  const computed = await computeTrialBalanceLive(userId, reportingCurrency, asOf)
  if (!computed.ok) return computed

  if (finalized) {
    await storeSnapshot(userId, dateOnly, computed.result)
  }

  return computed
}
