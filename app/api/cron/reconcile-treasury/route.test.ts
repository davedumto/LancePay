import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/treasury-reconciliation', () => ({
  reconcileTreasuryBalance: vi.fn(),
  TreasuryReconciliationConfigError: class TreasuryReconciliationConfigError extends Error {},
}))
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn() } }))

import { reconcileTreasuryBalance, TreasuryReconciliationConfigError } from '@/lib/treasury-reconciliation'
import { Decimal } from '@prisma/client/runtime/library'
import { GET } from './route'

function request() {
  return new Request('http://localhost/api/cron/reconcile-treasury', {
    headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  process.env.CRON_SECRET = 'test-cron-secret'
})

describe('GET /api/cron/reconcile-treasury', () => {
  it('rejects a request without the cron secret', async () => {
    const response = await GET(new Request('http://localhost/api/cron/reconcile-treasury'))
    expect(response.status).toBe(401)
    expect(reconcileTreasuryBalance).not.toHaveBeenCalled()
  })

  it('returns the reconciliation result for a matching dataset', async () => {
    vi.mocked(reconcileTreasuryBalance).mockResolvedValue({
      id: 'r1',
      expectedLiability: new Decimal('5000'),
      onChainBalance: new Decimal('5000.5'),
      driftAmount: new Decimal('0.5'),
      threshold: new Decimal('100'),
      alerted: false,
      hasDrift: false,
    })

    const body = await (await GET(request())).json()

    expect(body).toEqual({
      expectedLiability: '5000',
      onChainBalance: '5000.5',
      driftAmount: '0.5',
      threshold: '100',
      alerted: false,
    })
  })

  it('returns the reconciliation result for a drifting dataset', async () => {
    vi.mocked(reconcileTreasuryBalance).mockResolvedValue({
      id: 'r2',
      expectedLiability: new Decimal('5000'),
      onChainBalance: new Decimal('5300'),
      driftAmount: new Decimal('300'),
      threshold: new Decimal('100'),
      alerted: true,
      hasDrift: true,
    })

    const body = await (await GET(request())).json()
    expect(body.alerted).toBe(true)
    expect(body.driftAmount).toBe('300')
  })

  it('returns 422 when the treasury wallet is misconfigured', async () => {
    vi.mocked(reconcileTreasuryBalance).mockRejectedValue(
      new TreasuryReconciliationConfigError('TREASURY_WALLET_ADDRESS is not configured.'),
    )
    expect((await GET(request())).status).toBe(422)
  })

  it('returns 500 on an unexpected error', async () => {
    vi.mocked(reconcileTreasuryBalance).mockRejectedValue(new Error('horizon unreachable'))
    expect((await GET(request())).status).toBe(500)
  })
})
