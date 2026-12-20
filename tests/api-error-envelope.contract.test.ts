import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

// Contract test: sampled REST routes must return the canonical error
// envelope { error: { code, message, details? } } on 400, 401, 404 and 409.
// See docs/API_ERRORS.md and lib/api-error.ts.

vi.mock('@/lib/db', () => ({
  prisma: {
    user: { findUnique: vi.fn() },
    bankAccount: { findFirst: vi.fn() },
    transaction: { create: vi.fn(), findMany: vi.fn() },
    withdrawalTransaction: { create: vi.fn() },
    $transaction: vi.fn(),
  },
}))
vi.mock('@/lib/auth', () => ({ verifyAuthToken: vi.fn() }))
vi.mock('@/lib/crypto', () => ({ decrypt: vi.fn((v: string) => v) }))
vi.mock('@/lib/offramp', () => ({ initiateOfframp: vi.fn() }))
vi.mock('@/lib/stellar', () => ({
  getAccountBalance: vi.fn(),
  debitDelegatedUSDC: vi.fn(),
}))
vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), info: vi.fn() },
  logError: vi.fn(),
}))

import { prisma } from '@/lib/db'
import { verifyAuthToken } from '@/lib/auth'
import { initiateOfframp } from '@/lib/offramp'
import { getAccountBalance, debitDelegatedUSDC } from '@/lib/stellar'
import { GET as getWithdrawals, POST as postWithdrawal, __clearWithdrawalIdempotencyCache } from '@/app/api/withdrawals/route'
import { GET as getTransactions } from '@/app/api/transactions/route'

const mockUser = {
  id: 'user-1',
  privyId: 'privy-1',
  twoFactorEnabled: false,
  wallet: { address: 'GUSERADDRESS' },
  kycApplication: { id: 'kyc-1', userId: 'user-1', status: 'approved' },
  sanctionsScreening: { id: 'sanc-1', userId: 'user-1', status: 'clear' },
}

function authedRequest(url: string, body?: unknown, method = 'POST'): NextRequest {
  return new NextRequest(url, {
    method,
    headers: { authorization: 'Bearer token' },
    body: body ? JSON.stringify(body) : undefined,
  })
}

function expectEnvelope(json: any) {
  expect(json).toHaveProperty('error')
  expect(typeof json.error).toBe('object')
  expect(typeof json.error.code).toBe('string')
  expect(json.error.code.length).toBeGreaterThan(0)
  expect(typeof json.error.message).toBe('string')
  expect(json.error.message.length).toBeGreaterThan(0)
}

beforeEach(() => {
  vi.clearAllMocks()
  __clearWithdrawalIdempotencyCache()
  process.env.WITHDRAWAL_DELEGATE_SECRET_KEY = 'SDELEGATESECRET'
  process.env.TREASURY_WALLET_ADDRESS = 'GTREASURYADDRESS'
  vi.mocked(verifyAuthToken).mockResolvedValue({ userId: 'privy-1' } as any)
  vi.mocked(prisma.user.findUnique).mockResolvedValue(mockUser as any)
  vi.mocked(prisma.bankAccount.findFirst).mockResolvedValue({
    id: 'bank-1',
    userId: 'user-1',
    accountNumber: '0123456789',
    bankCode: '058',
    accountName: 'Test User',
  } as any)
  vi.mocked(getAccountBalance).mockResolvedValue([
    { asset_code: 'USDC', balance: '100' },
  ] as any)
  vi.mocked(debitDelegatedUSDC).mockResolvedValue({
    status: 'confirmed',
    hash: 'tx-hash-real',
  } as any)
  vi.mocked(initiateOfframp).mockResolvedValue({ transactionId: 'offramp-1' } as any)
  vi.mocked(prisma.transaction.create).mockResolvedValue({
    id: 'txn-1',
    status: 'pending',
  } as any)
  vi.mocked(prisma.withdrawalTransaction.create).mockResolvedValue({
    id: 'wd-1',
    status: 'pending',
  } as any)
  vi.mocked(prisma.$transaction).mockImplementation(async (callback: any) =>
    callback({
      userWithdrawalBalance: {
        upsert: vi.fn().mockResolvedValue({}),
        findUnique: vi.fn().mockResolvedValue({ userId: 'user-1', availableUsdc: 100 }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      transaction: {
        create: vi.fn().mockResolvedValue({ id: 'txn-1', status: 'pending' }),
      },
    }),
  )
})

describe('REST error envelope contract', () => {
  it('returns the envelope with 401 when unauthenticated (withdrawals POST)', async () => {
    const res = await postWithdrawal(
      new NextRequest('http://localhost/api/withdrawals', {
        method: 'POST',
        body: JSON.stringify({ amount: 10, bankAccountId: 'bank-1' }),
      }),
    )
    expect(res.status).toBe(401)
    expectEnvelope(await res.json())
  })

  it('returns the envelope with 401 when unauthenticated (transactions GET)', async () => {
    const res = await getTransactions(
      new NextRequest('http://localhost/api/transactions'),
    )
    expect(res.status).toBe(401)
    expectEnvelope(await res.json())
  })

  it('returns the envelope with 404 when the user does not exist', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(null)
    const res = await getTransactions(
      authedRequest('http://localhost/api/transactions', undefined, 'GET'),
    )
    expect(res.status).toBe(404)
    const json = await res.json()
    expectEnvelope(json)
    expect(json.error.code).toBe('NOT_FOUND')
  })

  it('returns the envelope with 400 on invalid input', async () => {
    const res = await postWithdrawal(
      authedRequest('http://localhost/api/withdrawals', {
        amount: 'not-a-number',
        bankAccountId: 'bank-1',
      }),
    )
    expect(res.status).toBe(400)
    const json = await res.json()
    expectEnvelope(json)
    expect(json.error.code).toBe('BAD_REQUEST')
  })

  it('returns the envelope with 400 on a tampered pagination cursor', async () => {
    const res = await getWithdrawals(
      authedRequest('http://localhost/api/withdrawals?cursor=!!!tampered!!!', undefined, 'GET'),
    )
    expect(res.status).toBe(400)
    const json = await res.json()
    expectEnvelope(json)
    expect(json.error.code).toBe('INVALID_CURSOR')
  })

  it('returns the envelope with 409 on an idempotency conflict', async () => {
    const body = { amount: 10, bankAccountId: 'bank-1', idempotencyKey: 'dup-key' }
    // Two concurrent submissions with the same idempotency key: the second
    // observes the in-flight claim and must get a 409 envelope.
    const [first, second] = await Promise.all([
      postWithdrawal(authedRequest('http://localhost/api/withdrawals', body)),
      postWithdrawal(authedRequest('http://localhost/api/withdrawals', body)),
    ])
    const statuses = [first.status, second.status].sort()
    expect(statuses).toEqual([201, 409])
    const conflict = first.status === 409 ? first : second
    const json = await conflict.json()
    expectEnvelope(json)
    expect(json.error.code).toBe('CONFLICT')
  })
})
