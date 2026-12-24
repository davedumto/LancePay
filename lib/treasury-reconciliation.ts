import { Decimal } from '@prisma/client/runtime/library'
import { prisma } from '@/lib/db'
import { getAccountBalance } from '@/lib/stellar'
import { sendAdminAlertEmail } from '@/lib/email'
import { logError } from '@/lib/logger'

const ASSET_CODE = 'USDC'

// Drift larger than this many USDC pages operators; matches the default used
// for the per-user withdrawal-ledger drift check in lib/withdrawal-ledger.ts.
const DEFAULT_DRIFT_ALERT_THRESHOLD = new Decimal('100')

function driftAlertThreshold(): Decimal {
  const raw = process.env.TREASURY_RECONCILIATION_ALERT_THRESHOLD
  if (!raw) return DEFAULT_DRIFT_ALERT_THRESHOLD
  try {
    const parsed = new Decimal(raw.trim())
    return parsed.isFinite() && parsed.gte(0) ? parsed : DEFAULT_DRIFT_ALERT_THRESHOLD
  } catch {
    return DEFAULT_DRIFT_ALERT_THRESHOLD
  }
}

export class TreasuryReconciliationConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TreasuryReconciliationConfigError'
  }
}

export interface TreasuryReconciliationResult {
  id: string
  expectedLiability: Decimal
  onChainBalance: Decimal
  driftAmount: Decimal
  threshold: Decimal
  alerted: boolean
  hasDrift: boolean
}

/**
 * Compares the sum of every user's withdrawal-ledger balance (the aggregate
 * amount the treasury is expected to be able to cover) against the treasury
 * wallet's actual on-chain USDC balance, records the comparison, and alerts
 * operators when the absolute drift exceeds
 * TREASURY_RECONCILIATION_ALERT_THRESHOLD (default 100 USDC).
 *
 * This is distinct from the per-user drift reconciled inline in
 * lib/withdrawal-ledger.ts and the per-wallet check in
 * app/api/ledger/drift-detection/route.ts: those compare each user's own
 * ledger/wallet against its own on-chain balance, while this compares the
 * ledger's *aggregate* liability against the *treasury* wallet that actually
 * backs withdrawals.
 */
export async function reconcileTreasuryBalance(): Promise<TreasuryReconciliationResult> {
  const treasuryAddress = process.env.TREASURY_WALLET_ADDRESS?.trim()
  if (!treasuryAddress) {
    throw new TreasuryReconciliationConfigError('TREASURY_WALLET_ADDRESS is not configured.')
  }

  const { _sum } = await prisma.userWithdrawalBalance.aggregate({
    _sum: { availableUsdc: true },
  })
  const expectedLiability = new Decimal(_sum.availableUsdc?.toString() ?? '0')

  const balances = await getAccountBalance(treasuryAddress)
  const assetBalance = balances.find((balance) => balance.asset_code === ASSET_CODE)
  const onChainBalance = new Decimal(assetBalance?.balance ?? '0')

  const driftAmount = onChainBalance.minus(expectedLiability)
  const threshold = driftAlertThreshold()
  const hasDrift = driftAmount.abs().gt(threshold)

  if (hasDrift) {
    await sendAdminAlertEmail({
      subject: 'Treasury reconciliation drift detected',
      message:
        'The treasury wallet\'s on-chain USDC balance drifted from the withdrawal ledger\'s aggregate expected liability by more than the configured threshold.',
      severity: 'warning',
      context: {
        expectedLiability: expectedLiability.toString(),
        onChainBalance: onChainBalance.toString(),
        driftAmount: driftAmount.toString(),
        threshold: threshold.toString(),
      },
      actionRequired:
        'Investigate recent withdrawals, refunds, or treasury transfers that could explain the drift before it grows further.',
    }).catch((err) => {
      logError(err, { context: 'Failed to send treasury reconciliation admin alert:' })
    })
  }

  const record = await prisma.treasuryReconciliation.create({
    data: {
      expectedLiability,
      onChainBalance,
      driftAmount,
      threshold,
      alerted: hasDrift,
    },
  })

  return {
    id: record.id,
    expectedLiability,
    onChainBalance,
    driftAmount,
    threshold,
    alerted: hasDrift,
    hasDrift,
  }
}
