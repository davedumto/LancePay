import { Decimal } from '@prisma/client/runtime/library'
import { prisma } from '@/lib/db'
import { logError } from '@/lib/logger'

/**
 * Number of days to retain fine-grained (per-poll) FX rate snapshots before
 * compacting them into daily aggregate rows.
 */
export const FINE_GRAINED_RETENTION_DAYS = 7

/** Source marker written on compacted daily aggregate snapshots. */
export const COMPACTED_SNAPSHOT_SOURCE = 'compacted-daily'

const RATE_SCALE = 8
const MS_PER_DAY = 24 * 60 * 60 * 1000

export interface CompactFxSnapshotsOptions {
  now?: Date
  fineGrainedRetentionDays?: number
}

export interface CompactFxSnapshotsResult {
  fineGrainedCutoff: string
  compactedBuckets: number
  createdCount: number
  deletedCount: number
  protectedCount: number
  failedBuckets: number
}

interface SnapshotCandidate {
  id: string
  fromCurrency: string
  toCurrency: string
  rate: Decimal | string | number
  source: string
  capturedAt: Date
}

function getUtcDayKey(date: Date): string {
  return date.toISOString().slice(0, 10)
}

function computeAverageRate(snapshots: SnapshotCandidate[]): Decimal {
  const sum = snapshots.reduce(
    (acc, snap) => acc.plus(new Decimal(snap.rate)),
    new Decimal(0),
  )
  return sum.div(snapshots.length).toDecimalPlaces(RATE_SCALE, Decimal.ROUND_HALF_UP)
}

/**
 * Compacts FX rate snapshots older than `fineGrainedRetentionDays` into one
 * daily average snapshot per `(fromCurrency, toCurrency, UTC day)`.
 *
 * Snapshots referenced by any `InvoiceFxLock` are never deleted so locked
 * invoices keep their exact audit trail and foreign-key integrity.
 */
export async function compactFxRateSnapshots(
  options: CompactFxSnapshotsOptions = {},
): Promise<CompactFxSnapshotsResult> {
  const now = options.now ?? new Date()
  const retentionDays = options.fineGrainedRetentionDays ?? FINE_GRAINED_RETENTION_DAYS
  if (!Number.isFinite(retentionDays) || retentionDays < 0) {
    throw new RangeError('fineGrainedRetentionDays must be a non-negative finite number')
  }

  const cutoff = new Date(now.getTime() - retentionDays * MS_PER_DAY)

  const candidates = await prisma.fxRateSnapshot.findMany({
    where: { capturedAt: { lt: cutoff } },
    orderBy: { capturedAt: 'asc' },
    select: {
      id: true,
      fromCurrency: true,
      toCurrency: true,
      rate: true,
      source: true,
      capturedAt: true,
    },
  })

  if (candidates.length === 0) {
    return {
      fineGrainedCutoff: cutoff.toISOString(),
      compactedBuckets: 0,
      createdCount: 0,
      deletedCount: 0,
      protectedCount: 0,
      failedBuckets: 0,
    }
  }

  const candidateIds = candidates.map((s) => s.id)
  const locks = await prisma.invoiceFxLock.findMany({
    where: { fxRateSnapshotId: { in: candidateIds } },
    select: { fxRateSnapshotId: true },
  })
  const protectedIds = new Set(locks.map((l) => l.fxRateSnapshotId))

  const buckets = new Map<string, SnapshotCandidate[]>()
  for (const snapshot of candidates) {
    const key = `${snapshot.fromCurrency}:${snapshot.toCurrency}:${getUtcDayKey(snapshot.capturedAt)}`
    const group = buckets.get(key)
    if (group) {
      group.push(snapshot)
    } else {
      buckets.set(key, [snapshot])
    }
  }

  let compactedBuckets = 0
  let createdCount = 0
  let deletedCount = 0
  let protectedCount = 0
  let failedBuckets = 0

  for (const [bucketKey, bucket] of buckets.entries()) {
    const unprotected = bucket.filter((s) => !protectedIds.has(s.id))
    protectedCount += bucket.length - unprotected.length

    if (unprotected.length === 0) {
      continue
    }

    // Already compacted to a single daily aggregate row — skip for idempotency.
    if (unprotected.length === 1 && unprotected[0].source === COMPACTED_SNAPSHOT_SOURCE) {
      continue
    }

    const avgRate = computeAverageRate(bucket)
    const representativeCapturedAt = bucket[bucket.length - 1].capturedAt
    const { fromCurrency, toCurrency } = bucket[0]
    const unprotectedIds = unprotected.map((s) => s.id)

    try {
      const deleted = await prisma.$transaction(async (tx) => {
        await tx.fxRateSnapshot.create({
          data: {
            fromCurrency,
            toCurrency,
            rate: avgRate,
            source: COMPACTED_SNAPSHOT_SOURCE,
            capturedAt: representativeCapturedAt,
          },
        })
        return tx.fxRateSnapshot.deleteMany({
          where: { id: { in: unprotectedIds } },
        })
      })
      compactedBuckets += 1
      createdCount += 1
      deletedCount += deleted.count
    } catch (error) {
      failedBuckets += 1
      logError(error, {
        context: `Failed to compact FX rate snapshot bucket ${bucketKey}:`,
      })
    }
  }

  return {
    fineGrainedCutoff: cutoff.toISOString(),
    compactedBuckets,
    createdCount,
    deletedCount,
    protectedCount,
    failedBuckets,
  }
}
