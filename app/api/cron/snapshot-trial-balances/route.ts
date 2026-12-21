import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { SUPPORTED_TRIAL_BALANCE_CURRENCIES } from '@/lib/trial-balance'
import { getTrialBalance } from '@/lib/trial-balance-snapshot'
import { logger } from '@/lib/logger'

const BATCH_SIZE = Number(process.env.TRIAL_BALANCE_CRON_BATCH_SIZE ?? 200)

/**
 * GET /api/cron/snapshot-trial-balances
 *
 * Proactively backfills yesterday's (now-finalized) trial balance snapshot
 * for every currency and every user with ledger activity, so the lazy
 * backfill in getTrialBalance() is a rare fallback rather than the normal
 * path. forceRecompute is used so a late-arriving JournalEntry/FxRateSnapshot
 * correction for yesterday is reflected rather than silently reusing a
 * snapshot an earlier manual read may have already written.
 */
export async function GET(request: Request) {
  const authHeader = request.headers.get('authorization')
  if (authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const now = new Date()
  const yesterday = new Date(now)
  yesterday.setUTCDate(yesterday.getUTCDate() - 1)

  let snapshotted = 0
  let failed = 0

  try {
    const userIds = await prisma.journalEntry.findMany({
      where: { date: { lte: yesterday } },
      select: { userId: true },
      distinct: ['userId'],
      take: BATCH_SIZE,
    })

    for (const { userId } of userIds) {
      for (const currency of SUPPORTED_TRIAL_BALANCE_CURRENCIES) {
        try {
          const result = await getTrialBalance(userId, currency, yesterday, { forceRecompute: true })
          if (result.ok) {
            snapshotted++
          } else {
            failed++
          }
        } catch (error) {
          failed++
          logger.error({ err: error, userId, currency }, 'Failed to snapshot trial balance')
        }
      }
    }

    return NextResponse.json({ snapshotted, failed, usersConsidered: userIds.length })
  } catch (error) {
    logger.error({ err: error }, 'GET /api/cron/snapshot-trial-balances error')
    return NextResponse.json({ error: 'Failed to snapshot trial balances' }, { status: 500 })
  }
}
