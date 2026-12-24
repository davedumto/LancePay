import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { verifyAuthToken } from '@/lib/auth'
import { logger } from '@/lib/logger'
import { isUniqueConstraintError } from '@/app/api/_lib/collective-wallet-auth'

/** Minimum time between manual bank-feed sync triggers for one account. */
export function getSyncCooldownMs(): number {
  const raw = Number.parseInt(process.env.BANK_FEED_SYNC_COOLDOWN_MS ?? '', 10)
  return Number.isFinite(raw) && raw > 0 ? raw : 5 * 60_000
}

function cooldownResponse(lastSyncedAt: Date, cooldownMs: number) {
  const elapsedMs = Date.now() - lastSyncedAt.getTime()
  const retryAfterSeconds = Math.max(1, Math.ceil((cooldownMs - elapsedMs) / 1000))
  return NextResponse.json(
    {
      error: 'Bank feed sync was triggered too recently. Please wait before retrying.',
      retryAfterSeconds,
    },
    { status: 429, headers: { 'Retry-After': String(retryAfterSeconds) } },
  )
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ bankAccountId: string }> },
) {
  try {
    const { bankAccountId } = await params
    const authToken = request.headers.get('authorization')?.replace('Bearer ', '')
    if (!authToken) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const claims = await verifyAuthToken(authToken)
    if (!claims) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const user = await prisma.user.findUnique({ where: { privyId: claims.userId } })
    if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 })

    const bankAccount = await prisma.bankAccount.findUnique({
      where: { id: bankAccountId },
    })

    if (!bankAccount || bankAccount.userId !== user.id) {
      return NextResponse.json({ error: 'Bank account not found or unauthorized' }, { status: 404 })
    }

    const cooldownMs = getSyncCooldownMs()
    const cooldownCutoff = new Date(Date.now() - cooldownMs)

    // Atomically claim the sync slot: only succeeds when the row is not
    // already 'syncing' and is outside its cooldown window, so two
    // concurrent triggers for the same account can't both pass a
    // check-then-act race and both start a sync.
    const claimed = await prisma.bankFeedSync.updateMany({
      where: {
        bankAccountId,
        status: { not: 'syncing' },
        OR: [{ lastSyncedAt: null }, { lastSyncedAt: { lte: cooldownCutoff } }],
      },
      data: { status: 'syncing', lastError: null },
    })

    let syncId: string
    if (claimed.count === 1) {
      const row = await prisma.bankFeedSync.findUniqueOrThrow({ where: { bankAccountId } })
      syncId = row.id
    } else {
      const existingSync = await prisma.bankFeedSync.findUnique({ where: { bankAccountId } })

      if (!existingSync) {
        // First sync ever for this account.
        try {
          const created = await prisma.bankFeedSync.create({
            data: { userId: user.id, bankAccountId, status: 'syncing', lastError: null },
          })
          syncId = created.id
        } catch (error) {
          if (isUniqueConstraintError(error)) {
            return NextResponse.json(
              { error: 'A sync is already in progress for this bank account' },
              { status: 409 },
            )
          }
          throw error
        }
      } else if (existingSync.status === 'syncing') {
        return NextResponse.json(
          { error: 'A sync is already in progress for this bank account' },
          { status: 409 },
        )
      } else if (existingSync.lastSyncedAt && existingSync.lastSyncedAt > cooldownCutoff) {
        return cooldownResponse(existingSync.lastSyncedAt, cooldownMs)
      } else {
        // Transient: row changed between the updateMany and this read. Treat
        // as still in progress rather than silently double-claiming it.
        return NextResponse.json(
          { error: 'A sync is already in progress for this bank account' },
          { status: 409 },
        )
      }
    }

    try {
      // Simulate/perform sync operation
      const updated = await prisma.bankFeedSync.update({
        where: { id: syncId },
        data: {
          status: 'idle',
          lastSyncedAt: new Date(),
          lastError: null,
        },
      })

      return NextResponse.json(
        {
          message: 'Bank feed synchronization triggered successfully',
          sync: updated,
        },
        { status: 200 },
      )
    } catch (syncError: any) {
      // Record lastError and ensure status is not stuck in syncing
      await prisma.bankFeedSync.update({
        where: { id: syncId },
        data: {
          status: 'failed',
          lastError: syncError?.message || 'Sync operation failed',
        },
      })
      throw syncError
    }
  } catch (error) {
    logger.error({ err: error }, 'POST /api/bank-feed-syncs/[bankAccountId]/trigger error')
    return NextResponse.json({ error: 'Failed to trigger bank feed sync' }, { status: 500 })
  }
}
