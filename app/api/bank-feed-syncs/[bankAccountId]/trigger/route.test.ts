import { NextRequest } from 'next/server'
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'

const userFindUnique = vi.fn()
const bankAccountFindUnique = vi.fn()
const bankFeedSyncUpdateMany = vi.fn()
const bankFeedSyncFindUnique = vi.fn()
const bankFeedSyncFindUniqueOrThrow = vi.fn()
const bankFeedSyncCreate = vi.fn()
const bankFeedSyncUpdate = vi.fn()

vi.mock('@/lib/db', () => ({
  prisma: {
    user: { findUnique: (...args: any[]) => userFindUnique(...args) },
    bankAccount: { findUnique: (...args: any[]) => bankAccountFindUnique(...args) },
    bankFeedSync: {
      updateMany: (...args: any[]) => bankFeedSyncUpdateMany(...args),
      findUnique: (...args: any[]) => bankFeedSyncFindUnique(...args),
      findUniqueOrThrow: (...args: any[]) => bankFeedSyncFindUniqueOrThrow(...args),
      create: (...args: any[]) => bankFeedSyncCreate(...args),
      update: (...args: any[]) => bankFeedSyncUpdate(...args),
    },
  },
}))
vi.mock('@/lib/auth', () => ({ verifyAuthToken: vi.fn() }))
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn() } }))
vi.mock('@/app/api/_lib/collective-wallet-auth', () => ({
  isUniqueConstraintError: (error: any) => error?.code === 'P2002',
}))

import { POST, getSyncCooldownMs } from './route'
import { verifyAuthToken } from '@/lib/auth'

const USER = { id: 'user-1', privyId: 'privy-1' }
const BANK_ACCOUNT = { id: 'acct-1', userId: 'user-1' }

function makeRequest() {
  return new NextRequest('http://localhost/api/bank-feed-syncs/acct-1/trigger', {
    method: 'POST',
    headers: { authorization: 'Bearer token' },
  })
}

function context() {
  return { params: Promise.resolve({ bankAccountId: 'acct-1' }) }
}

describe('POST /api/bank-feed-syncs/[bankAccountId]/trigger', () => {
  const originalEnv = { ...process.env }

  beforeEach(() => {
    vi.clearAllMocks()
    delete process.env.BANK_FEED_SYNC_COOLDOWN_MS
    vi.mocked(verifyAuthToken).mockResolvedValue({ userId: 'privy-1' } as any)
    userFindUnique.mockResolvedValue(USER)
    bankAccountFindUnique.mockResolvedValue(BANK_ACCOUNT)
    bankFeedSyncUpdate.mockResolvedValue({ id: 'sync-1', status: 'idle' })
  })

  afterEach(() => {
    process.env = { ...originalEnv }
  })

  it('rejects an unauthenticated request', async () => {
    const res = await POST(
      new NextRequest('http://localhost/api/bank-feed-syncs/acct-1/trigger', { method: 'POST' }),
      context(),
    )
    expect(res.status).toBe(401)
  })

  it('404s when the bank account does not belong to the caller', async () => {
    bankAccountFindUnique.mockResolvedValue({ id: 'acct-1', userId: 'someone-else' })
    const res = await POST(makeRequest(), context())
    expect(res.status).toBe(404)
  })

  it('claims the sync slot and succeeds for a first-ever sync', async () => {
    bankFeedSyncUpdateMany.mockResolvedValue({ count: 0 })
    bankFeedSyncFindUnique.mockResolvedValue(null)
    bankFeedSyncCreate.mockResolvedValue({ id: 'sync-1', status: 'syncing' })

    const res = await POST(makeRequest(), context())
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.message).toContain('triggered successfully')
    expect(bankFeedSyncUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'idle' }) }),
    )
  })

  it('claims the sync slot and succeeds when the account has synced before and is outside cooldown', async () => {
    bankFeedSyncUpdateMany.mockResolvedValue({ count: 1 })
    bankFeedSyncFindUniqueOrThrow.mockResolvedValue({ id: 'sync-1', status: 'syncing' })

    const res = await POST(makeRequest(), context())
    expect(res.status).toBe(200)
  })

  it('rejects with 409 when a sync is already in progress', async () => {
    bankFeedSyncUpdateMany.mockResolvedValue({ count: 0 })
    bankFeedSyncFindUnique.mockResolvedValue({
      id: 'sync-1',
      status: 'syncing',
      lastSyncedAt: null,
    })

    const res = await POST(makeRequest(), context())
    expect(res.status).toBe(409)
  })

  it('rejects with 429 and Retry-After when triggered within the cooldown window', async () => {
    bankFeedSyncUpdateMany.mockResolvedValue({ count: 0 })
    const lastSyncedAt = new Date(Date.now() - 60_000) // 1 minute ago
    bankFeedSyncFindUnique.mockResolvedValue({
      id: 'sync-1',
      status: 'idle',
      lastSyncedAt,
    })

    const res = await POST(makeRequest(), context())
    const body = await res.json()

    expect(res.status).toBe(429)
    expect(res.headers.get('Retry-After')).toBeTruthy()
    expect(body.retryAfterSeconds).toBeGreaterThan(0)
  })

  it('allows a retrigger once the cooldown has fully elapsed', async () => {
    bankFeedSyncUpdateMany.mockResolvedValue({ count: 1 })
    bankFeedSyncFindUniqueOrThrow.mockResolvedValue({ id: 'sync-1', status: 'syncing' })

    const res = await POST(makeRequest(), context())
    expect(res.status).toBe(200)

    const where = bankFeedSyncUpdateMany.mock.calls[0][0].where
    expect(where.OR).toEqual([{ lastSyncedAt: null }, { lastSyncedAt: { lte: expect.any(Date) } }])
  })

  it('respects a custom BANK_FEED_SYNC_COOLDOWN_MS override', () => {
    process.env.BANK_FEED_SYNC_COOLDOWN_MS = '60000'
    expect(getSyncCooldownMs()).toBe(60_000)
  })

  it('falls back to the default cooldown for an invalid override', () => {
    process.env.BANK_FEED_SYNC_COOLDOWN_MS = 'not-a-number'
    expect(getSyncCooldownMs()).toBe(5 * 60_000)
  })

  it('records lastError and marks the sync failed when the sync step throws', async () => {
    bankFeedSyncUpdateMany.mockResolvedValue({ count: 0 })
    bankFeedSyncFindUnique.mockResolvedValue(null)
    bankFeedSyncCreate.mockResolvedValue({ id: 'sync-1', status: 'syncing' })
    bankFeedSyncUpdate
      .mockRejectedValueOnce(new Error('provider timeout'))
      .mockResolvedValueOnce({ id: 'sync-1', status: 'failed' })

    const res = await POST(makeRequest(), context())
    expect(res.status).toBe(500)
    expect(bankFeedSyncUpdate).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        data: expect.objectContaining({ status: 'failed', lastError: 'provider timeout' }),
      }),
    )
  })

  it('does not double-claim when create loses a race to a concurrent trigger', async () => {
    bankFeedSyncUpdateMany.mockResolvedValue({ count: 0 })
    bankFeedSyncFindUnique.mockResolvedValue(null)
    const conflict: any = new Error('unique constraint')
    conflict.code = 'P2002'
    bankFeedSyncCreate.mockRejectedValue(conflict)

    const res = await POST(makeRequest(), context())
    expect(res.status).toBe(409)
  })
})
