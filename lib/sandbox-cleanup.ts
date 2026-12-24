import type { PrismaClient } from '@prisma/client'

/**
 * How long an expired/inactive sandbox session's row is kept around after it
 * stops being usable, before cleanup deletes it. Sessions carry only
 * synthetic seedData scoped to their own row (never written into the live
 * User/Wallet/Invoice tables), so deleting one has no effect on real data.
 */
export const SANDBOX_CLEANUP_GRACE_MS = 24 * 60 * 60 * 1000 // 24h

export interface CleanupExpiredSandboxSessionsResult {
  deletedCount: number
}

/**
 * Deletes sandbox sessions that have been past `expiresAt` for more than the
 * grace period, regardless of whether their `status` was ever flipped to
 * `expired` (that flip only happens lazily, on the next create for the same
 * app). The grace period gives the developer portal a short window to show
 * "this sandbox expired" before the row disappears, instead of deleting the
 * instant the TTL lapses.
 */
export async function cleanupExpiredSandboxSessions(
  prisma: Pick<PrismaClient, 'sandboxSession'>,
  gracePeriodMs: number = SANDBOX_CLEANUP_GRACE_MS
): Promise<CleanupExpiredSandboxSessionsResult> {
  const expiredBefore = new Date(Date.now() - gracePeriodMs)

  const { count } = await prisma.sandboxSession.deleteMany({
    where: { expiresAt: { lte: expiredBefore } },
  })

  return { deletedCount: count }
}
