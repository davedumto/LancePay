import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/db', () => ({
  prisma: {
    userWithdrawalBalance: { aggregate: vi.fn() },
    treasuryReconciliation: { create: vi.fn() },
  },
}))
vi.mock('@/lib/stellar', () => ({ getAccountBalance: vi.fn() }))
vi.mock('@/lib/email', () => ({ sendAdminAlertEmail: vi.fn() }))
vi.mock('@/lib/logger', () => ({ logError: vi.fn(), logger: { error: vi.fn(), warn: vi.fn() } }))

import { prisma } from '@/lib/db'
import { getAccountBalance } from '@/lib/stellar'
import { sendAdminAlertEmail } from '@/lib/email'
import { reconcileTreasuryBalance, TreasuryReconciliationConfigError } from './treasury-reconciliation'

beforeEach(() => {
  vi.clearAllMocks()
  process.env.TREASURY_WALLET_ADDRESS = 'GTREASURYADDRESS'
  delete process.env.TREASURY_RECONCILIATION_ALERT_THRESHOLD
  vi.mocked(prisma.treasuryReconciliation.create).mockImplementation(async ({ data }: any) => ({
    id: 'reconciliation-1',
    ...data,
  }))
  vi.mocked(sendAdminAlertEmail).mockResolvedValue({ success: true } as any)
})

describe('reconcileTreasuryBalance', () => {
  it('throws a config error when the treasury wallet is not configured', async () => {
    delete process.env.TREASURY_WALLET_ADDRESS
    await expect(reconcileTreasuryBalance()).rejects.toBeInstanceOf(TreasuryReconciliationConfigError)
  })

  it('records a matching dataset with no alert when balances agree within threshold', async () => {
    vi.mocked(prisma.userWithdrawalBalance.aggregate).mockResolvedValue({
      _sum: { availableUsdc: '5000' },
    } as any)
    vi.mocked(getAccountBalance).mockResolvedValue([
      { asset_code: 'USDC', balance: '5000.5' } as any,
    ])

    const result = await reconcileTreasuryBalance()

    expect(result.hasDrift).toBe(false)
    expect(result.alerted).toBe(false)
    expect(result.driftAmount.toString()).toBe('0.5')
    expect(sendAdminAlertEmail).not.toHaveBeenCalled()
    expect(prisma.treasuryReconciliation.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ alerted: false }) }),
    )
  })

  it('alerts and records drift when on-chain balance exceeds the ledger liability beyond threshold', async () => {
    vi.mocked(prisma.userWithdrawalBalance.aggregate).mockResolvedValue({
      _sum: { availableUsdc: '5000' },
    } as any)
    vi.mocked(getAccountBalance).mockResolvedValue([
      { asset_code: 'USDC', balance: '5200' } as any,
    ])

    const result = await reconcileTreasuryBalance()

    expect(result.hasDrift).toBe(true)
    expect(result.alerted).toBe(true)
    expect(result.driftAmount.toString()).toBe('200')
    expect(sendAdminAlertEmail).toHaveBeenCalledWith(
      expect.objectContaining({ subject: 'Treasury reconciliation drift detected' }),
    )
  })

  it('alerts when on-chain balance is below the ledger liability beyond threshold', async () => {
    vi.mocked(prisma.userWithdrawalBalance.aggregate).mockResolvedValue({
      _sum: { availableUsdc: '5000' },
    } as any)
    vi.mocked(getAccountBalance).mockResolvedValue([
      { asset_code: 'USDC', balance: '4800' } as any,
    ])

    const result = await reconcileTreasuryBalance()

    expect(result.hasDrift).toBe(true)
    expect(result.driftAmount.toString()).toBe('-200')
    expect(sendAdminAlertEmail).toHaveBeenCalled()
  })

  it('treats a missing USDC trustline/balance on the treasury wallet as zero', async () => {
    vi.mocked(prisma.userWithdrawalBalance.aggregate).mockResolvedValue({
      _sum: { availableUsdc: '10' },
    } as any)
    vi.mocked(getAccountBalance).mockResolvedValue([{ asset_code: 'XLM', balance: '100' } as any])

    const result = await reconcileTreasuryBalance()

    expect(result.onChainBalance.toString()).toBe('0')
    expect(result.driftAmount.toString()).toBe('-10')
  })

  it('treats no ledger rows at all (sum null) as zero expected liability', async () => {
    vi.mocked(prisma.userWithdrawalBalance.aggregate).mockResolvedValue({
      _sum: { availableUsdc: null },
    } as any)
    vi.mocked(getAccountBalance).mockResolvedValue([{ asset_code: 'USDC', balance: '0' } as any])

    const result = await reconcileTreasuryBalance()

    expect(result.expectedLiability.toString()).toBe('0')
    expect(result.hasDrift).toBe(false)
  })

  it('honors a custom TREASURY_RECONCILIATION_ALERT_THRESHOLD', async () => {
    process.env.TREASURY_RECONCILIATION_ALERT_THRESHOLD = '500'
    vi.mocked(prisma.userWithdrawalBalance.aggregate).mockResolvedValue({
      _sum: { availableUsdc: '5000' },
    } as any)
    vi.mocked(getAccountBalance).mockResolvedValue([{ asset_code: 'USDC', balance: '5200' } as any])

    const result = await reconcileTreasuryBalance()

    expect(result.hasDrift).toBe(false)
    expect(sendAdminAlertEmail).not.toHaveBeenCalled()
  })

  it('does not let a failed admin alert email block recording the reconciliation', async () => {
    vi.mocked(prisma.userWithdrawalBalance.aggregate).mockResolvedValue({
      _sum: { availableUsdc: '5000' },
    } as any)
    vi.mocked(getAccountBalance).mockResolvedValue([{ asset_code: 'USDC', balance: '5300' } as any])
    vi.mocked(sendAdminAlertEmail).mockRejectedValue(new Error('smtp down'))

    const result = await reconcileTreasuryBalance()

    expect(result.alerted).toBe(true)
    expect(prisma.treasuryReconciliation.create).toHaveBeenCalled()
  })
})
