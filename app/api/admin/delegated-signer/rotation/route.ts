import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { logger } from '@/lib/logger'
import { verifyAuthToken } from '@/lib/auth'
import { isAdmin } from '@/lib/authorization'
import {
  recordDelegatedSignerRotation,
  resolveDelegatedSigners,
} from '@/lib/delegated-signer'

/**
 * POST /api/admin/delegated-signer/rotation
 *
 * Records a delegated withdrawal signer rotation in the shared audit store.
 * Call this after changing WITHDRAWAL_DELEGATE_SECRET_KEY /
 * WITHDRAWAL_DELEGATE_SECRET_KEY_PREVIOUS so the rotation is durable and
 * attributable. See docs/DELEGATED_SIGNER.md for the full procedure.
 */
export async function POST(request: NextRequest) {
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

    const body = await request.json().catch(() => ({}))
    const keyId = typeof body?.keyId === 'string' ? body.keyId : 'primary'
    const note = typeof body?.note === 'string' ? body.note : undefined

    const signers = resolveDelegatedSigners()
    if (signers.length === 0) {
      return NextResponse.json(
        { error: 'No delegated signer is configured' },
        { status: 409 },
      )
    }

    const record = await recordDelegatedSignerRotation({
      keyId,
      actor: user.email ?? user.id,
      ...(note ? { note } : {}),
    })

    return NextResponse.json({
      recorded: true,
      rotation: record,
      activeSigners: signers.map((s) => ({ keyId: s.keyId, publicKey: s.publicKey })),
    })
  } catch (error) {
    logger.error({ err: error }, 'POST /api/admin/delegated-signer/rotation error')
    return NextResponse.json({ error: 'Failed to record signer rotation' }, { status: 500 })
  }
}
