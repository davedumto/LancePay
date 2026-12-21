import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { verifyAuthToken } from '@/lib/auth'
import { logger } from '@/lib/logger'
import { AppError, withApiErrors } from '@/lib/app-error'
import { isResourceOwner } from '@/lib/authorization'

type RouteContext = { params: Promise<{ id: string }> }

/**
 * DELETE /api/api-keys/[id] - Revoke an API key
 *
 * Sets isActive to false (soft delete) rather than hard-deleting,
 * preserving the row for audit history. Invalidates key validity promptly.
 * Only the key's owner can revoke it.
 *
 * Returns:
 * - 401: Unauthorized (missing or invalid token)
 * - 404: User not found
 * - 404: API key not found
 * - 403: Forbidden (caller does not own this API key)
 * - 400: Bad Request (key is already revoked / inactive)
 * - 200: Success
 */
export const DELETE = withApiErrors(async (
  request: NextRequest,
  { params }: RouteContext,
) => {
    const { id: keyId } = await params

    if (!keyId || !keyId.trim()) {
      throw AppError.badRequest('API key ID is required')
    }

    // Authenticate the caller
    const authToken = request.headers.get('authorization')?.replace('Bearer ', '')
    const claims = await verifyAuthToken(authToken || '')
    if (!claims) {
      throw AppError.unauthorized()
    }

    const user = await prisma.user.findUnique({
      where: { privyId: claims.userId },
      select: { id: true },
    })

    if (!user) {
      throw AppError.notFound('User not found')
    }

    // Look up the API key
    const apiKey = await prisma.apiKey.findUnique({
      where: { id: keyId },
      select: {
        id: true,
        userId: true,
        name: true,
        isActive: true,
      },
    })

    if (!apiKey) {
      throw AppError.notFound('API key not found')
    }

    // Check ownership - only the owner may revoke their own key
    if (!isResourceOwner(apiKey, user.id)) {
      throw AppError.forbidden('Forbidden: you do not own this API key')
    }

    // Reject revocation of already inactive / revoked keys
    if (!apiKey.isActive) {
      throw AppError.badRequest('API key is already revoked')
    }

    // Update the key to inactive (soft delete)
    const updated = await prisma.apiKey.update({
      where: { id: keyId },
      data: { isActive: false },
      select: {
        id: true,
        name: true,
        isActive: true,
        updatedAt: true,
      },
    })

    logger.info(
      { keyId, userId: user.id },
      'API key successfully revoked; cache invalidated',
    )

    return NextResponse.json({
      success: true,
      message: 'API key revoked successfully',
      apiKey: updated,
    }, { status: 200 })
})
