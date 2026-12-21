import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { verifyAuthToken } from '@/lib/auth'
import { isAdmin } from '@/lib/authorization'
import { getServerEnv } from '@/lib/server-env'
import { getTreasuryWalletStatus } from '@/lib/treasury'
import { classifyConnectionMode, maskDatabaseHost } from '@/lib/db-url'
import { logger, logError } from '@/lib/logger'

/**
 * GET /api/admin/health
 *
 * Admin-only deployment health snapshot. The treasury wallet is reported with
 * a masked address only — the full address is never serialized to clients.
 */
export async function GET(request: NextRequest) {
  try {
    const authToken = request.headers.get('authorization')?.replace('Bearer ', '')
    if (!authToken) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const claims = await verifyAuthToken(authToken)
    if (!claims) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const user = await prisma.user.findUnique({ where: { privyId: claims.userId } })
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }
    if (!isAdmin(user)) {
      return NextResponse.json({ error: 'Forbidden: admin access required' }, { status: 403 })
    }

    let environment: Record<string, unknown> = { nodeEnv: process.env.NODE_ENV }
    try {
      const env = getServerEnv()
      environment = {
        stellarNetwork: env.stellarNetwork,
        nodeEnv: process.env.NODE_ENV,
      }
    } catch (error: any) {
      // Invalid env config must not hide the treasury status — report it.
      environment = { nodeEnv: process.env.NODE_ENV, envError: error?.message }
    }
    const treasury = await getTreasuryWalletStatus()

    const healthy = treasury.configured && treasury.accountExists !== false && !treasury.equalsFundingWallet

    const directUrlMode = process.env.DIRECT_URL ? classifyConnectionMode(process.env.DIRECT_URL) : 'unknown'

    return NextResponse.json({
      status: healthy ? 'ok' : 'degraded',
      checkedAt: new Date().toISOString(),
      environment,
      database: {
        mode: classifyConnectionMode(process.env.DATABASE_URL),
        host: maskDatabaseHost(process.env.DATABASE_URL),
        migrationsMode: directUrlMode,
        // Migrations run through DIRECT_URL and need a direct connection —
        // PgBouncer's transaction-mode pooling breaks prepared statements.
        migrationsThroughPooledUrl: directUrlMode === 'pooled',
      },
      treasury: {
        configured: treasury.configured,
        addressMasked: treasury.addressMasked,
        equalsFundingWallet: treasury.equalsFundingWallet,
        accountExists: treasury.accountExists,
        ...(treasury.horizonError ? { horizonError: treasury.horizonError } : {}),
      },
    })
  } catch (error) {
    logError(error, { context: 'GET /api/admin/health error' })
    logger.error({ err: error }, 'GET /api/admin/health failed')
    return NextResponse.json({ error: 'Health check failed' }, { status: 500 })
  }
}
