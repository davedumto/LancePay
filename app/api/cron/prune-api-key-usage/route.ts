import { NextResponse } from 'next/server'
import { pruneOldApiKeyUsage, USAGE_RETENTION_DAYS } from '@/lib/api-key-usage'
import { logger } from '@/lib/logger'

/**
 * GET /api/cron/prune-api-key-usage (#2236)
 *
 * Deletes ApiKeyUsageDaily rows older than the retention window so the
 * usage table doesn't grow unbounded. Daily granularity means there's
 * nothing finer-grained to "aggregate" into - the rows themselves already
 * are the aggregate - so pruning is the retention mechanism here.
 */
export async function GET(request: Request) {
  const authHeader = request.headers.get('authorization')
  if (authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const deletedCount = await pruneOldApiKeyUsage(USAGE_RETENTION_DAYS)
    logger.info({ deletedCount, retentionDays: USAGE_RETENTION_DAYS }, 'Pruned old API key usage rows')
    return NextResponse.json({ deletedCount, retentionDays: USAGE_RETENTION_DAYS })
  } catch (error) {
    logger.error({ err: error }, 'Failed to prune API key usage rows')
    return NextResponse.json({ error: 'Failed to prune API key usage' }, { status: 500 })
  }
}
