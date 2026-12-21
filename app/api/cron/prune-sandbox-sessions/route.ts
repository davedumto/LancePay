import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { cleanupExpiredSandboxSessions } from '@/lib/sandbox-cleanup'
import { logger } from '@/lib/logger'

/**
 * GET /api/cron/prune-sandbox-sessions
 *
 * Deletes developer-portal sandbox sessions well past their expiry so they
 * don't accumulate indefinitely in the shared SandboxSession table.
 */
export async function GET(request: Request) {
  const authHeader = request.headers.get('authorization')
  if (authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const { deletedCount } = await cleanupExpiredSandboxSessions(prisma)
    logger.info({ deletedCount }, 'Pruned expired sandbox sessions')
    return NextResponse.json({ deletedCount })
  } catch (error) {
    logger.error({ err: error }, 'GET /api/cron/prune-sandbox-sessions failed')
    return NextResponse.json({ error: 'Failed to prune sandbox sessions' }, { status: 500 })
  }
}
