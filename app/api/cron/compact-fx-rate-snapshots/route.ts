import { NextResponse } from 'next/server'
import { logger, logError } from '@/lib/logger'
import { compactFxRateSnapshots } from '@/lib/fx-snapshot-retention'

/**
 * GET /api/cron/compact-fx-rate-snapshots
 *
 * Retains fine-grained FX rate snapshots for the short-term window and
 * compacts older snapshots into daily average rows while preserving any
 * snapshot referenced by an InvoiceFxLock.
 */
export async function GET(request: Request) {
  const authHeader = request.headers.get('authorization')
  if (!process.env.CRON_SECRET || authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const result = await compactFxRateSnapshots()

    logger.info(
      { event: 'fx_rate_snapshot.compaction', ...result },
      'FX rate snapshot compaction completed',
    )

    return NextResponse.json({
      success: true,
      ...result,
    })
  } catch (error) {
    logError(error, {
      context: 'Fatal error running FX rate snapshot compaction cron:',
    })
    return NextResponse.json(
      { error: 'Internal server error processing cron jobs' },
      { status: 500 },
    )
  }
}
