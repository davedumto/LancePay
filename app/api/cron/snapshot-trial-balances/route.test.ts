import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/db', () => ({
  prisma: { journalEntry: { findMany: vi.fn() } },
}))
vi.mock('@/lib/trial-balance-snapshot', () => ({ getTrialBalance: vi.fn() }))
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn() } }))

import { prisma } from '@/lib/db'
import { getTrialBalance } from '@/lib/trial-balance-snapshot'
import { GET } from './route'

function request() {
  return new Request('http://localhost/api/cron/snapshot-trial-balances', {
    headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  process.env.CRON_SECRET = 'test-cron-secret'
  vi.mocked(prisma.journalEntry.findMany).mockResolvedValue([])
})

describe('GET /api/cron/snapshot-trial-balances', () => {
  it('rejects a request without the cron secret', async () => {
    const response = await GET(new Request('http://localhost/api/cron/snapshot-trial-balances'))
    expect(response.status).toBe(401)
  })

  it('snapshots both supported currencies for every distinct user with ledger activity', async () => {
    vi.mocked(prisma.journalEntry.findMany).mockResolvedValue([{ userId: 'user-1' }, { userId: 'user-2' }] as any)
    vi.mocked(getTrialBalance).mockResolvedValue({ ok: true, result: {} as any })

    const body = await (await GET(request())).json()

    expect(getTrialBalance).toHaveBeenCalledTimes(4)
    expect(getTrialBalance).toHaveBeenCalledWith('user-1', 'USDC', expect.any(Date), { forceRecompute: true })
    expect(getTrialBalance).toHaveBeenCalledWith('user-1', 'NGN', expect.any(Date), { forceRecompute: true })
    expect(body).toEqual({ snapshotted: 4, failed: 0, usersConsidered: 2 })
  })

  it('counts a per-user/currency computation error as failed without aborting the run', async () => {
    vi.mocked(prisma.journalEntry.findMany).mockResolvedValue([{ userId: 'user-1' }] as any)
    vi.mocked(getTrialBalance)
      .mockResolvedValueOnce({ ok: false, error: 'No exchange rate available' })
      .mockResolvedValueOnce({ ok: true, result: {} as any })

    const body = await (await GET(request())).json()

    expect(body).toEqual({ snapshotted: 1, failed: 1, usersConsidered: 1 })
  })

  it('catches a thrown error for one user/currency and still reports the rest', async () => {
    vi.mocked(prisma.journalEntry.findMany).mockResolvedValue([{ userId: 'user-1' }] as any)
    vi.mocked(getTrialBalance)
      .mockRejectedValueOnce(new Error('db unavailable'))
      .mockResolvedValueOnce({ ok: true, result: {} as any })

    const body = await (await GET(request())).json()

    expect(body).toEqual({ snapshotted: 1, failed: 1, usersConsidered: 1 })
  })

  it('returns 500 when the distinct-user lookup itself fails', async () => {
    vi.mocked(prisma.journalEntry.findMany).mockRejectedValue(new Error('database unavailable'))
    expect((await GET(request())).status).toBe(500)
  })
})
