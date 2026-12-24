import { NextRequest } from 'next/server'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { Decimal } from '@prisma/client/runtime/library'

const userFindUnique = vi.fn()
const proposalFindUnique = vi.fn()
const proposalUpdate = vi.fn()

vi.mock('@/lib/db', () => ({
  prisma: {
    user: { findUnique: (...args: any[]) => userFindUnique(...args) },
    ledgerDriftCorrectionProposal: {
      findUnique: (...args: any[]) => proposalFindUnique(...args),
      update: (...args: any[]) => proposalUpdate(...args),
    },
  },
}))
vi.mock('@/lib/auth', () => ({ verifyAuthToken: vi.fn() }))
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn() } }))

import { POST } from './route'
import { verifyAuthToken } from '@/lib/auth'

const REVIEWER = { id: 'admin-1', role: 'admin' }
const PROPOSER = { id: 'proposer-1', role: 'finance' }

function makeRequest() {
  return new NextRequest('http://localhost/api/ledger/drift-corrections/prop-1/reject', {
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

describe('POST /api/ledger/drift-corrections/[id]/reject', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(verifyAuthToken).mockResolvedValue({ userId: 'privy-admin' } as any)
    userFindUnique.mockResolvedValue(REVIEWER)
    proposalUpdate.mockImplementation(async ({ data }: any) => ({
      id: 'prop-1',
      status: data.status,
      amount: new Decimal('25.5'),
      currency: 'USDC',
      reviewedById: data.reviewedById,
      reviewedAt: data.reviewedAt,
    }))
  })

  it('rejects an unauthenticated request', async () => {
    const res = await POST(new NextRequest('http://localhost/x', { method: 'POST' }), context())
    expect(res.status).toBe(401)
  })

  it('404s when the proposal does not exist', async () => {
    proposalFindUnique.mockResolvedValue(null)
    const res = await POST(makeRequest(), context())
    expect(res.status).toBe(404)
  })

  it('409s when the proposal is not pending', async () => {
    proposalFindUnique.mockResolvedValue(pendingProposal({ status: 'rejected' }))
    const res = await POST(makeRequest(), context())
    expect(res.status).toBe(409)
  })

  it('403s when the reviewer is the proposer', async () => {
    userFindUnique.mockResolvedValue(PROPOSER)
    proposalFindUnique.mockResolvedValue(pendingProposal())
    const res = await POST(makeRequest(), context())
    expect(res.status).toBe(403)
  })

  it('marks the proposal rejected without touching any balance', async () => {
    proposalFindUnique.mockResolvedValue(pendingProposal())
    const res = await POST(makeRequest(), context())
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.proposal.status).toBe('rejected')
    expect(body.proposal.reviewedById).toBe(REVIEWER.id)
  })
})
