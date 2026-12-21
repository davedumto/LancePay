import { prisma } from '@/lib/db'

/**
 * Per-API-key usage statistics (#2236): request/error counters bucketed
 * by UTC day, for the developer-portal usage dashboard.
 */

/** How long raw daily rows are kept before being rolled up and deleted. */
export const USAGE_RETENTION_DAYS = 90

function startOfUtcDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
}

/**
 * Record one request against an API key's usage counters for today (UTC).
 * Upserts so concurrent requests for the same key/day increment the same
 * row instead of racing to create duplicate rows (the (apiKeyId, date)
 * unique constraint backs this).
 */
export async function recordApiKeyUsage(apiKeyId: string, isError: boolean): Promise<void> {
  const date = startOfUtcDay(new Date())

  await prisma.apiKeyUsageDaily.upsert({
    where: { apiKeyId_date: { apiKeyId, date } },
    create: {
      apiKeyId,
      date,
      requestCount: 1,
      errorCount: isError ? 1 : 0,
    },
    update: {
      requestCount: { increment: 1 },
      ...(isError ? { errorCount: { increment: 1 } } : {}),
    },
  })
}

export interface ApiKeyUsageDayStat {
  date: string // YYYY-MM-DD
  requestCount: number
  errorCount: number
}

/**
 * Read usage stats for one API key across an inclusive date range.
 * `from`/`to` are UTC calendar days.
 */
export async function getApiKeyUsage(
  apiKeyId: string,
  from: Date,
  to: Date,
): Promise<ApiKeyUsageDayStat[]> {
  const rows = await prisma.apiKeyUsageDaily.findMany({
    where: {
      apiKeyId,
      date: { gte: startOfUtcDay(from), lte: startOfUtcDay(to) },
    },
    orderBy: { date: 'asc' },
    select: { date: true, requestCount: true, errorCount: true },
  })

  return rows.map((row) => ({
    date: row.date.toISOString().slice(0, 10),
    requestCount: row.requestCount,
    errorCount: row.errorCount,
  }))
}

/**
 * Delete daily usage rows older than the retention window. Intended to run
 * on a schedule (same pattern as the existing stale-API-key sweep), not on
 * every request - this is a maintenance operation, not request-path logic.
 * Returns the number of rows deleted.
 */
export async function pruneOldApiKeyUsage(
  retentionDays: number = USAGE_RETENTION_DAYS,
): Promise<number> {
  const threshold = startOfUtcDay(new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000))
  const result = await prisma.apiKeyUsageDaily.deleteMany({
    where: { date: { lt: threshold } },
  })
  return result.count
}
