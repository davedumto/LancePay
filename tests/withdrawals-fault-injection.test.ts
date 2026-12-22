import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { POST } from '@/app/api/withdrawals/route'
import { prisma } from '@/lib/db'
import { verifyAuthToken } from '@/lib/auth'
import { debitDelegatedUSDC, getAccountBalance } from '@/lib/stellar'
import { getOfframpWithdrawalStatus } from '@/lib/offramp'
import { createFaultyFetch } from './helpers/fault-injection'

// NOTE: '@/lib/offramp' is intentionally NOT mocked — these tests run the
// real initiateOfframp/getOfframpWithdrawalStatus against a fault-injected
// global fetch so provider failures surface exactly as they would in prod.

vi.mock('@/lib/db', () => ({
  prisma: {
    user: { findUnique: vi.fn() },
    bankAccount: { findFirst: vi.fn() },
    transaction: { create: vi.fn(), findUnique: vi.fn() },
    withdrawalTransaction: { create: vi.fn() },
    $transaction: vi.fn(),
  },
}))

vi.mock('@/lib/auth', () => ({
  verifyAuthToken: vi.fn(),
}))

vi.mock('@/lib/stellar', () => ({
  getAccountBalance: vi.fn(),
  debitDelegatedUSDC: vi.fn(),
}))

vi.mock('@/lib/rate-limit', () => ({
  twoFactorLimiter: { check: vi.fn().mockReturnValue({ allowed: true }) },
  buildRateLimitResponse: vi.fn(),
}))

vi.mock('@/lib/crypto', () => ({
  decrypt: vi.fn().mockReturnValue('decrypted_secret'),
}))

vi.mock('@/lib/email', () => ({
  sendAdminAlertEmail: vi.fn().mockResolvedValue({ success: true }),
  sendPaymentReceivedEmail: vi.fn(),
}))

const originalEnv = { ...process.env }

function makeRequest(body: unknown) {
  return new NextRequest('http://localhost:3000/api/withdrawals', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', authorization: 'Bearer t' },
    body: JSON.stringify(body),
  })
}

let ledgerTx: {
  userWithdrawalBalance: {
    upsert: ReturnType<typeof vi.fn>
    findUnique: ReturnType<typeof vi.fn>
    update: ReturnType<typeof vi.fn>
    updateMany: ReturnType<typeof vi.fn>
  }
  withdrawalLedgerAudit: { create: ReturnType<typeof vi.fn> }
  transaction: { create: ReturnType<typeof vi.fn> }
}

function mockHappyPath() {
  const user = {
    id: 'user-1',
    privyId: 'privy-1',
    twoFactorEnabled: false,
    wallet: { address: 'GUSERWALLET' },
    kycApplication: { status: 'approved' },
    sanctionsScreening: { status: 'clear' },
  }
  vi.mocked(verifyAuthToken).mockResolvedValue({ userId: 'privy-1' } as never)
  vi.mocked(prisma.user.findUnique).mockResolvedValue(user as never)
  vi.mocked(prisma.bankAccount.findFirst).mockResolvedValue({
    id: 'bank-1',
    accountNumber: '1234567890',
    bankCode: '001',
    accountName: 'John Doe',
  } as never)
  vi.mocked(getAccountBalance).mockResolvedValue([
    { asset_code: 'USDC', balance: '100.0' },
  ] as never)
  vi.mocked(debitDelegatedUSDC).mockResolvedValue({
    status: 'confirmed',
    hash: 'stellar-debit-hash',
  } as never)
  vi.mocked(prisma.transaction.findUnique).mockResolvedValue(null as never)

  const txClient = {
    userWithdrawalBalance: {
      upsert: vi.fn().mockResolvedValue({}),
      findUnique: vi.fn().mockResolvedValue({ userId: 'user-1', availableUsdc: 100 }),
      update: vi.fn().mockResolvedValue({}),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    withdrawalLedgerAudit: { create: vi.fn() },
    transaction: { create: vi.fn().mockResolvedValue({ id: 'pending-tx-1' }) },
  }
  vi.mocked(prisma.$transaction).mockImplementation(async (fn: never) =>
    (fn as (tx: unknown) => Promise<unknown>)(txClient),
  )
  ledgerTx = txClient
  return { user, txClient }
}

beforeEach(() => {
  vi.clearAllMocks()
  process.env = { ...originalEnv }
  process.env.WITHDRAWAL_DELEGATE_SECRET_KEY = 'SDELEGATESECRET'
  process.env.TREASURY_WALLET_ADDRESS = 'GTREASURYADDRESS'
  process.env.OFFRAMP_API_KEY = 'offramp-key'
  process.env.OFFRAMP_API_SECRET = 'offramp-secret'
  process.env.OFFRAMP_API_URL = 'https://offramp.example.com'
  mockHappyPath()
})

afterEach(() => {
  process.env = { ...originalEnv }
  vi.unstubAllGlobals()
})

// Each fault asserts the resulting Transaction / balance / provider state —
// the point of the harness is that funds can be left in limbo, and the tests
// pin down exactly where.

describe('withdrawal fault injection', () => {
  it('timeout: ledger debited + on-chain debit submitted, but no payout record is created', async () => {
    const faulty = createFaultyFetch({ mode: 'timeout' })
    vi.stubGlobal('fetch', faulty.fetch)

    const res = await POST(makeRequest({ amount: 50, bankAccountId: 'bank-1' }))
    const json = await res.json()

    expect(res.status).toBe(500)
    expect(json.error).toMatch(/timed out|timeout/i)

    // The request was dispatched before timing out, so the provider may have
    // it — same unknown-outcome class as lost-response. Meanwhile the
    // on-chain debit already happened and the ledger was debited.
    expect(debitDelegatedUSDC).toHaveBeenCalled()
    expect(faulty.calls).toHaveLength(1)
    expect(ledgerTx.userWithdrawalBalance.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { availableUsdc: { decrement: expect.anything() } },
      }),
    )

    // Limbo state: pending Transaction row exists inside the $transaction,
    // but no final Transaction with externalId and no WithdrawalTransaction.
    expect(prisma.transaction.create).not.toHaveBeenCalled()
    expect(prisma.withdrawalTransaction.create).not.toHaveBeenCalled()
  })

  it('504 gateway error: provider rejects, no Transaction or WithdrawalTransaction persisted', async () => {
    const faulty = createFaultyFetch({ mode: 'http-error', status: 504 })
    vi.stubGlobal('fetch', faulty.fetch)

    const res = await POST(makeRequest({ amount: 50, bankAccountId: 'bank-1' }))

    expect(res.status).toBe(500)
    expect(faulty.calls).toHaveLength(1)
    expect(faulty.calls[0].url).toBe('https://offramp.example.com/withdrawals')
    expect(debitDelegatedUSDC).toHaveBeenCalled()
    expect(ledgerTx.userWithdrawalBalance.updateMany).toHaveBeenCalled()
    expect(prisma.transaction.create).not.toHaveBeenCalled()
    expect(prisma.withdrawalTransaction.create).not.toHaveBeenCalled()
  })

  it('connection reset: same limbo shape as a gateway error', async () => {
    const faulty = createFaultyFetch({ mode: 'connection-reset' })
    vi.stubGlobal('fetch', faulty.fetch)

    const res = await POST(makeRequest({ amount: 50, bankAccountId: 'bank-1' }))

    expect(res.status).toBe(500)
    expect(faulty.calls).toHaveLength(1)
    expect(prisma.withdrawalTransaction.create).not.toHaveBeenCalled()
  })

  it('truncated JSON body: provider 200 but body is unparseable — transactionId is empty', async () => {
    const faulty = createFaultyFetch({ mode: 'truncated-json' })
    vi.stubGlobal('fetch', faulty.fetch)

    const res = await POST(makeRequest({ amount: 50, bankAccountId: 'bank-1' }))
    const json = await res.json()

    // The route treats the empty transactionId as a real payout reference.
    expect(res.status).toBe(201)
    expect(json.message).toBe('Withdrawal initiated')
    expect(prisma.transaction.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ externalId: '' }),
      }),
    )
    expect(prisma.withdrawalTransaction.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ stellarTxId: '' }),
      }),
    )
  })

  it('partial fields: provider 200 missing transactionId produces an empty externalId', async () => {
    const faulty = createFaultyFetch({ mode: 'partial-fields', partialBody: { status: 'pending' } })
    vi.stubGlobal('fetch', faulty.fetch)

    const res = await POST(makeRequest({ amount: 50, bankAccountId: 'bank-1' }))

    expect(res.status).toBe(201)
    expect(prisma.transaction.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ externalId: '' }),
      }),
    )
  })

  it('lost response: provider processed the payout but the client saw a failure — status lookup reconciles', async () => {
    const faulty = createFaultyFetch({ mode: 'lost-response' })
    vi.stubGlobal('fetch', faulty.fetch)

    const res = await POST(makeRequest({ amount: 50, bankAccountId: 'bank-1' }))

    expect(res.status).toBe(500)
    // The provider DID receive the withdrawal request.
    expect(faulty.calls).toHaveLength(1)
    const sentBody = JSON.parse(faulty.calls[0].body ?? '{}')
    expect(sentBody.reference).toMatch(/^wd_/)

    // No local record exists for the payout — this is the dangerous limbo.
    expect(prisma.transaction.create).not.toHaveBeenCalled()
    expect(prisma.withdrawalTransaction.create).not.toHaveBeenCalled()

    // Recovery: look the withdrawal up by reference once fetch is healthy.
    const healthy = createFaultyFetch({
      mode: 'partial-fields',
      partialBody: { transactionId: 'prov-tx-9', status: 'completed' },
    })
    // partial-fields returns 200 with our body; use it as the "healthy" path.
    vi.stubGlobal('fetch', healthy.fetch)
    const status = await getOfframpWithdrawalStatus(sentBody.reference)
    expect(status).toEqual({ transactionId: 'prov-tx-9', status: 'completed' })
  })

  it('off-ramp status lookup: 404 means the provider never saw the reference', async () => {
    const faulty = createFaultyFetch({ mode: 'http-error', status: 404 })
    vi.stubGlobal('fetch', faulty.fetch)

    const status = await getOfframpWithdrawalStatus('wd_missing')
    expect(status).toBeNull()
  })

  it('off-ramp status lookup timeout throws OfframpUnknownOutcomeError', async () => {
    const faulty = createFaultyFetch({ mode: 'timeout' })
    vi.stubGlobal('fetch', faulty.fetch)

    await expect(getOfframpWithdrawalStatus('wd_x')).rejects.toMatchObject({
      name: 'OfframpUnknownOutcomeError',
      outcome: 'unknown',
    })
  })
})
