import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/db', () => ({
  prisma: {
    journalEntry: { findMany: vi.fn() },
    fxRateSnapshot: { findFirst: vi.fn() },
    trialBalanceSnapshot: { findUnique: vi.fn(), upsert: vi.fn() },
  },
}))

import { prisma } from '@/lib/db'
import { getTrialBalance, isFinalizedDay, toUtcDateOnly } from './trial-balance-snapshot'

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(prisma.journalEntry.findMany).mockResolvedValue([])
  vi.mocked(prisma.trialBalanceSnapshot.upsert).mockResolvedValue({} as any)
})

describe('toUtcDateOnly / isFinalizedDay', () => {
  it('truncates to a UTC day boundary', () => {
    expect(toUtcDateOnly(new Date('2026-09-02T14:32:11Z')).toISOString()).toBe('2026-09-02T00:00:00.000Z')
  })

  it('treats yesterday as finalized and today/tomorrow as not', () => {
    const now = new Date('2026-09-02T12:00:00Z')
    expect(isFinalizedDay(new Date('2026-09-01T00:00:00Z'), now)).toBe(true)
    expect(isFinalizedDay(new Date('2026-09-02T00:00:00Z'), now)).toBe(false)
    expect(isFinalizedDay(new Date('2026-09-03T00:00:00Z'), now)).toBe(false)
  })
})

describe('getTrialBalance', () => {
  const pastDate = new Date('2026-09-01T10:00:00Z')

  it('always computes live for today, never reading or writing a snapshot', async () => {
    const today = new Date()
    vi.mocked(prisma.journalEntry.findMany).mockResolvedValue([
      { debitAccount: 'cash', creditAccount: 'revenue', amount: 10, currency: 'USDC' },
    ] as any)

    const result = await getTrialBalance('user-1', 'USDC', today)

    expect(result.ok).toBe(true)
    expect(prisma.trialBalanceSnapshot.findUnique).not.toHaveBeenCalled()
    expect(prisma.trialBalanceSnapshot.upsert).not.toHaveBeenCalled()
  })

  it('serves a finalized day from an existing snapshot without recomputing', async () => {
    vi.mocked(prisma.trialBalanceSnapshot.findUnique).mockResolvedValue({
      asOfDate: toUtcDateOnly(pastDate),
      reportingCurrency: 'USDC',
      rateSource: null,
      lines: [{ account: 'cash', debits: 5, credits: 0, balance: 5, discrepancy: true }],
      totalDebits: 5,
      totalCredits: 0,
      balanced: false,
    } as any)

    const result = await getTrialBalance('user-1', 'USDC', pastDate)

    expect(result.ok).toBe(true)
    if (result.ok) expect(result.result.totalDebits).toBe(5)
    expect(prisma.journalEntry.findMany).not.toHaveBeenCalled()
  })

  it('recomputes live and backfills the snapshot on a gap (finalized day, no stored snapshot)', async () => {
    vi.mocked(prisma.trialBalanceSnapshot.findUnique).mockResolvedValue(null)
    vi.mocked(prisma.journalEntry.findMany).mockResolvedValue([
      { debitAccount: 'cash', creditAccount: 'revenue', amount: 20, currency: 'USDC' },
    ] as any)

    const result = await getTrialBalance('user-1', 'USDC', pastDate)

    expect(result.ok).toBe(true)
    if (result.ok) expect(result.result.totalDebits).toBe(20)
    expect(prisma.trialBalanceSnapshot.upsert).toHaveBeenCalledTimes(1)
  })

  it('forceRecompute bypasses an existing snapshot and overwrites it', async () => {
    vi.mocked(prisma.trialBalanceSnapshot.findUnique).mockResolvedValue({
      asOfDate: toUtcDateOnly(pastDate),
      reportingCurrency: 'USDC',
      rateSource: null,
      lines: [],
      totalDebits: 999,
      totalCredits: 999,
      balanced: true,
    } as any)
    vi.mocked(prisma.journalEntry.findMany).mockResolvedValue([
      { debitAccount: 'cash', creditAccount: 'revenue', amount: 7, currency: 'USDC' },
    ] as any)

    const result = await getTrialBalance('user-1', 'USDC', pastDate, { forceRecompute: true })

    expect(prisma.trialBalanceSnapshot.findUnique).not.toHaveBeenCalled()
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.result.totalDebits).toBe(7)
    expect(prisma.trialBalanceSnapshot.upsert).toHaveBeenCalledTimes(1)
  })

  it('propagates a live-computation error without storing a snapshot', async () => {
    vi.mocked(prisma.trialBalanceSnapshot.findUnique).mockResolvedValue(null)
    vi.mocked(prisma.journalEntry.findMany).mockResolvedValue([
      { debitAccount: 'cash', creditAccount: 'revenue', amount: 20, currency: 'NGN' },
    ] as any)
    vi.mocked(prisma.fxRateSnapshot.findFirst).mockResolvedValue(null)

    const result = await getTrialBalance('user-1', 'USDC', pastDate)

    expect(result.ok).toBe(false)
    expect(prisma.trialBalanceSnapshot.upsert).not.toHaveBeenCalled()
  })
})
