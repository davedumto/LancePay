import { NextRequest } from 'next/server'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { Decimal } from '@prisma/client/runtime/library'

const userFindUnique = vi.fn()
const proposalFindUnique = vi.fn()
const balanceUpsert = vi.fn()
const balanceUpdate = vi.fn()
const findingUpdate = vi.fn()
const proposalUpdate = vi.fn()

vi.mock('@/lib/db', () => ({
  prisma: {
    user: { findUnique: (...args: any[]) => userFindUnique(...args) },
    ledgerDriftCorrectionProposal: {
      findUnique: (...args: any[]) => proposalFindUnique(...args),
      update: (...args: any[]) => proposalUpdate(...args),
    },
    userWithdrawalBalance: {
      upsert: (...args: any[]) => balanceUpsert(...args),
      update: (...args: any[]) => balanceUpdate(...args),
    },
    ledgerDriftFinding: {
      update: (...args: any[]) => findingUpdate(...args),
    },
    $transaction: async (fn: any) =>
      fn({
        userWithdrawalBalance: { upsert: balanceUpsert, update: balanceUpdate },
        ledgerDriftFinding: { update: findingUpdate },
        ledgerDriftCorrectionProposal: { update: proposalUpdate },
      }),
  },
}))
vi.mock('@/lib/auth', () => ({ verifyAuthToken: vi.fn() }))
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn() } }))

import { POST } from './route'
import { verifyAuthToken } from '@/lib/auth'

const REVIEWER = { id: 'admin-1', role: 'admin' }
const PROPOSER = { id: 'proposer-1', role: 'finance' }

function makeRequest() {
  return new NextRequest('http://localhost/api/ledger/drift-corrections/prop-1/approve', {
    method: 'POST',
    headers: { authorization: 'Bearer token' },
  })
}

function context() {
  return { params: Promise.resolve({ id: 'prop-1' }) }
}

function pendingProposal(overrides: Record<string, unknown> = {}) {
  return {
    id: 'prop-1',
    driftFindingId: 'finding-1',
    proposedById: PROPOSER.id,
    amount: new Decimal('25.5'),
    currency: 'USDC',
    status: 'pending',
    driftFinding: { userId: 'user-1', status: 'open' },
    ...overrides,
  }
}

describe('POST /api/ledger/drift-corrections/[id]/approve', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(verifyAuthToken).mockResolvedValue({ userId: 'privy-admin' } as any)
    userFindUnique.mockResolvedValue(REVIEWER)
    balanceUpsert.mockResolvedValue({ userId: 'user-1', availableUsdc: new Decimal('100') })
    balanceUpdate.mockResolvedValue({})
    findingUpdate.mockResolvedValue({})
    proposalUpdate.mockImplementation(async ({ data }: any) => ({
      id: 'prop-1',
      status: data.status,
      amount: new Decimal('25.5'),
      currency: 'USDC',
      beforeBalance: data.beforeBalance,
      afterBalance: data.afterBalance,
      reviewedById: data.reviewedById,
      reviewedAt: data.reviewedAt,
    }))
  })

  it('rejects an unauthenticated request', async () => {
    const res = await POST(
      new NextRequest('http://localhost/x', { method: 'POST' }),
      context(),
    )
    expect(res.status).toBe(401)
  })

  it('rejects a non-admin/finance role', async () => {
    userFindUnique.mockResolvedValue({ id: 'viewer-1', role: 'freelancer' })
    const res = await POST(makeRequest(), context())
    expect(res.status).toBe(403)
  })

  it('404s when the proposal does not exist', async () => {
    proposalFindUnique.mockResolvedValue(null)
    const res = await POST(makeRequest(), context())
    expect(res.status).toBe(404)
  })

  it('409s when the proposal is not pending', async () => {
    proposalFindUnique.mockResolvedValue(pendingProposal({ status: 'approved' }))
    const res = await POST(makeRequest(), context())
    expect(res.status).toBe(409)
  })

  it('403s when the reviewer is the same person who proposed the correction', async () => {
    userFindUnique.mockResolvedValue(PROPOSER)
    proposalFindUnique.mockResolvedValue(pendingProposal())
    const res = await POST(makeRequest(), context())
    expect(res.status).toBe(403)
  })

  it('applies the correction and records before/after balances', async () => {
    proposalFindUnique.mockResolvedValue(pendingProposal())
    const res = await POST(makeRequest(), context())
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.proposal.status).toBe('approved')
    expect(body.proposal.beforeBalance).toBe('100')
    expect(body.proposal.afterBalance).toBe('125.5')
    expect(balanceUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { availableUsdc: expect.any(Decimal) } }),
    )
    expect(findingUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'resolved' }) }),
    )
  })

  it('rejects with 409 instead of applying a correction that would go negative', async () => {
    balanceUpsert.mockResolvedValue({ userId: 'user-1', availableUsdc: new Decimal('10') })
    proposalFindUnique.mockResolvedValue(pendingProposal({ amount: new Decimal('-50') }))

    const res = await POST(makeRequest(), context())
    expect(res.status).toBe(409)
    expect(balanceUpdate).not.toHaveBeenCalled()
  })
})
