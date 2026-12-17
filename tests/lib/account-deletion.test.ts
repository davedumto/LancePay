import { describe, it, expect, vi } from 'vitest'
import { buildDeletionBlockerGuidance, findDeletionBlockers } from '@/lib/account-deletion'

function makeDb(overrides: Record<string, unknown> = {}) {
  return {
    invoice: {
      count: vi.fn(async (args: { where?: Record<string, unknown> }) => {
        const where = args?.where as { escrowEnabled?: boolean } | undefined
        if (where?.escrowEnabled === true) return (overrides.activeEscrowInvoices as number) ?? 0
        return (overrides.unpaidInvoices as number) ?? 0
      }),
      aggregate: vi.fn().mockResolvedValue({ _sum: { amount: (overrides.activeEscrowAmount as string | null) ?? null } }),
    },
    dispute: { count: vi.fn().mockResolvedValue((overrides.activeDisputes as number) ?? 0) },
    payoutBatch: { count: vi.fn().mockResolvedValue((overrides.pendingBatches as number) ?? 0) },
    withdrawalTransaction: { count: vi.fn().mockResolvedValue((overrides.pendingWithdrawals as number) ?? 0) },
    userWithdrawalBalance: {
      findUnique: vi.fn().mockResolvedValue(
        overrides.availableUsdc === undefined || overrides.availableUsdc === null
          ? null
          : { availableUsdc: overrides.availableUsdc },
      ),
    },
    walletSigner: {
      findMany: vi.fn().mockResolvedValue(((overrides.signerWalletIds as string[]) ?? []).map((walletId) => ({ walletId }))),
    },
    multisigProposal: {
      count: vi.fn().mockResolvedValue((overrides.pendingCollectiveProposals as number) ?? 0),
      aggregate: vi.fn().mockResolvedValue({ _sum: { amountUsdc: (overrides.pendingCollectiveAmount as string | null) ?? null } }),
    },
  }
}

describe('findDeletionBlockers', () => {
  it('returns no blockers for a clean account', async () => {
    const db = makeDb({ availableUsdc: '0' })
    await expect(findDeletionBlockers(db as never, 'user-1')).resolves.toEqual([])
  })

  it('blocks non-zero USDC balance with amount', async () => {
    const db = makeDb({ availableUsdc: '12.5000000' })
    await expect(findDeletionBlockers(db as never, 'user-1')).resolves.toEqual([
      { type: 'nonzero_usdc_balance', count: 1, amountUsdc: '12.5000000' },
    ])
  })

  it('blocks active escrow invoices with count and amount', async () => {
    const db = makeDb({ activeEscrowInvoices: 2, activeEscrowAmount: '300.00' })
    await expect(findDeletionBlockers(db as never, 'user-1')).resolves.toEqual([
      { type: 'active_escrow', count: 2, amountUsdc: '300.00' },
    ])
  })

  it('blocks open collective wallet proposals with count and amount', async () => {
    const db = makeDb({ signerWalletIds: ['w1', 'w2'], pendingCollectiveProposals: 1, pendingCollectiveAmount: '80.00' })
    const blockers = await findDeletionBlockers(db as never, 'user-1')
    expect(blockers).toEqual([
      { type: 'pending_collective_proposals', count: 1, amountUsdc: '80.00' },
    ])
    expect(db.multisigProposal.count).toHaveBeenCalledWith({
      where: { walletId: { in: ['w1', 'w2'] }, status: { in: ['pending'] } },
    })
  })

  it('skips collective proposal lookup when user has no wallet memberships', async () => {
    const db = makeDb({ signerWalletIds: [] })
    await findDeletionBlockers(db as never, 'user-1')
    expect(db.multisigProposal.count).not.toHaveBeenCalled()
  })

  it('reports all blocker categories together', async () => {
    const db = makeDb({
      unpaidInvoices: 1,
      activeDisputes: 2,
      pendingBatches: 1,
      pendingWithdrawals: 1,
      availableUsdc: '5.00',
      activeEscrowInvoices: 1,
      activeEscrowAmount: '100.00',
      signerWalletIds: ['w1'],
      pendingCollectiveProposals: 3,
      pendingCollectiveAmount: '40.00',
    })
    await expect(findDeletionBlockers(db as never, 'user-1')).resolves.toEqual([
      { type: 'unpaid_invoices', count: 1 },
      { type: 'active_disputes', count: 2 },
      { type: 'pending_payouts', count: 2 },
      { type: 'nonzero_usdc_balance', count: 1, amountUsdc: '5.00' },
      { type: 'active_escrow', count: 1, amountUsdc: '100.00' },
      { type: 'pending_collective_proposals', count: 3, amountUsdc: '40.00' },
    ])
  })
})

describe('buildDeletionBlockerGuidance', () => {
  it('returns withdrawal/transfer guidance for each blocker type', () => {
    const guidance = buildDeletionBlockerGuidance([
      { type: 'nonzero_usdc_balance', count: 1, amountUsdc: '5.00' },
      { type: 'active_escrow', count: 1, amountUsdc: '10.00' },
      { type: 'pending_collective_proposals', count: 1, amountUsdc: '1.00' },
    ])
    expect(guidance.find((g) => g.type === 'nonzero_usdc_balance')?.message).toMatch(/Withdraw/i)
    expect(guidance.find((g) => g.type === 'active_escrow')?.message).toMatch(/escrow/i)
    expect(guidance.find((g) => g.type === 'pending_collective_proposals')?.message).toMatch(/collective wallets/i)
  })
})
