import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { verifyAuthToken } from '@/lib/auth'
import { logger } from '@/lib/logger'
import { AppError, withApiErrors } from '@/lib/app-error'

// DELETE /api/whitelist-addresses/[id] — remove a whitelisted withdrawal address
//
// In-flight withdrawal protection (approach b - allow deletion):
// Withdrawals store the destination address as a snapshot (withdrawAddress field)
// at creation time, not as a foreign key reference to WhitelistAddress.
// This means deleting a WhitelistAddress has NO effect on in-flight withdrawals,
// since the withdrawal has already captured the address value. Therefore, allowing
// deletion is safe and doesn't introduce any data inconsistency.

async function getAuthenticatedUser(request: NextRequest) {
  const authToken = request.headers.get('authorization')?.replace('Bearer ', '')
  if (!authToken) return null
  const claims = await verifyAuthToken(authToken)
  if (!claims) return null
  return prisma.user.findUnique({ where: { privyId: claims.userId }, select: { id: true } })
}

export const DELETE = withApiErrors(async (
  request: NextRequest,
  { params }: any,
) => {
    const user = await getAuthenticatedUser(request)
    if (!user) throw AppError.unauthorized()

    const {} = await params
    if (!id || typeof id !== 'string' || !id.trim()) {
      throw AppError.badRequest('Address ID is required')
    }

    // Verify ownership: ensure the whitelisted address belongs to the authenticated user
    const address = await prisma.whitelistAddress.findFirst({
      where: { id, userId: user.id },
    })

    if (!address) {
      throw AppError.notFound('Whitelisted address not found')
    }

    // Delete the whitelisted address
    // Safe to delete even if withdrawals are in-flight, since withdrawals
    // snapshot the address value at creation time
    await prisma.whitelistAddress.delete({ where: { id } })

    logger.info(
      { userId: user.id, addressId: id, address: address.address },
      'DELETE /api/whitelist-addresses/[id]',
    )

    return new NextResponse(null, { status: 204 })
})
