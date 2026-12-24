import { NextResponse } from 'next/server'
import { reconcileTreasuryBalance, TreasuryReconciliationConfigError } from '@/lib/treasury-reconciliation'
import { logger } from '@/lib/logger'

/**
 * GET /api/cron/reconcile-treasury
 *
 * Scheduled reconciliation between the withdrawal ledger's aggregate
 * expected liability and the treasury wallet's actual on-chain USDC
 * balance. Alerts operators (via reconcileTreasuryBalance's own admin email)
 * when drift exceeds the configured threshold, and always records the
 * comparison for audit/trend purposes.
 */
export async function GET(request: Request) {
  const authHeader = request.headers.get('authorization')
  if (authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const result = await reconcileTreasuryBalance()
    return NextResponse.json({
      expectedLiability: result.expectedLiability.toString(),
      onChainBalance: result.onChainBalance.toString(),
      driftAmount: result.driftAmount.toString(),
      threshold: result.threshold.toString(),
      alerted: result.alerted,
    })
  } catch (error) {
    if (error instanceof TreasuryReconciliationConfigError) {
      logger.error({ err: error }, 'Treasury reconciliation skipped: misconfigured')
      return NextResponse.json({ error: error.message }, { status: 422 })
    }
    logger.error({ err: error }, 'GET /api/cron/reconcile-treasury error')
    return NextResponse.json({ error: 'Failed to reconcile treasury balance' }, { status: 500 })
  }
}
