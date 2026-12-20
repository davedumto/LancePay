import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { verifyAuthToken } from '@/lib/auth'
import {
  logger,
  RUNTIME_LOG_LEVELS,
  getEffectiveLogLevel,
  setRuntimeLogLevel,
} from '@/lib/logger'
import { isAdmin } from '@/lib/authorization'

async function requireAdmin(request: NextRequest) {
  const authToken = request.headers.get('authorization')?.replace('Bearer ', '')
  if (!authToken) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }

  const claims = await verifyAuthToken(authToken)
  if (!claims) return { error: NextResponse.json({ error: 'Invalid token' }, { status: 401 }) }

  const user = await prisma.user.findUnique({ where: { privyId: claims.userId } })
  if (!user) return { error: NextResponse.json({ error: 'User not found' }, { status: 404 }) }
  if (!isAdmin(user)) {
    return { error: NextResponse.json({ error: 'Forbidden: admin access required' }, { status: 403 }) }
  }
  return { user }
}

export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request)
  if ('error' in auth) return auth.error

  const currentLevel = await getEffectiveLogLevel()
  return NextResponse.json({ currentLevel })
}

export async function PATCH(request: NextRequest) {
  try {
    const auth = await requireAdmin(request)
    if ('error' in auth) return auth.error
    const { user } = auth

    const body = await request.json().catch(() => ({}))
    const { level } = body

    if (!level || typeof level !== 'string') {
      return NextResponse.json(
        { error: 'level is required', validLevels: RUNTIME_LOG_LEVELS },
        { status: 400 },
      )
    }

    if (!(RUNTIME_LOG_LEVELS as readonly string[]).includes(level)) {
      return NextResponse.json(
        { error: `Invalid log level. Must be one of: ${RUNTIME_LOG_LEVELS.join(', ')}` },
        { status: 400 },
      )
    }

    const previousLevel = await getEffectiveLogLevel()

    // Persist to the shared store first so every serverless instance picks the
    // level up within the logger cache TTL; then apply locally for immediacy.
    await setRuntimeLogLevel(level, user.email)

    logger.info(
      { adminId: user.id, adminEmail: user.email, previousLevel, newLevel: level },
      'Runtime log level changed',
    )

    return NextResponse.json({
      previousLevel,
      currentLevel: level,
      changedBy: user.email,
      changedAt: new Date().toISOString(),
    })
  } catch (error) {
    logger.error({ err: error }, 'PATCH /api/routes-d/system/log-level error')
    return NextResponse.json({ error: 'Failed to update log level' }, { status: 500 })
  }
}
