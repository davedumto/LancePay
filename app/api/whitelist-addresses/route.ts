import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { verifyAuthToken } from '@/lib/auth'
import { isValidStellarAddress } from '@/lib/stellar'
import { createWhitelistAddressSchema } from '@/lib/validations'
import { AppError, withApiErrors } from '@/lib/app-error'

/**
 * Cooldown duration in milliseconds (24 hours)
 * This determines how long after creation an address becomes usable for withdrawals
 */
const WHITELIST_COOLDOWN_MS = 24 * 60 * 60 * 1000

/**
 * Validate bank account format.
 * For now, this validates Nigerian bank account format:
 * - 10 digits
 * - matches common format for Nigerian banks
 *
 * Note: This can be extended in the future to support other formats
 * (IBAN for EU accounts, etc.) as needed.
 */
function isValidBankAccountFormat(address: string): boolean {
  // Nigerian bank account format: 10 digits
  return /^\d{10}$/.test(address)
}

/**
 * Validate address based on network type
 */
function validateAddressForNetwork(address: string, network: string): { valid: boolean; error?: string } {
  const trimmed = address.trim()

  if (network === 'stellar') {
    if (!isValidStellarAddress(trimmed)) {
      return {
        valid: false,
        error: 'Invalid Stellar address. Must be a 56-character address starting with "G".',
      }
    }
    return { valid: true }
  }

  if (network === 'bank') {
    if (!isValidBankAccountFormat(trimmed)) {
      return {
        valid: false,
        error: 'Invalid bank account format. Must be a 10-digit account number.',
      }
    }
    return { valid: true }
  }

  return {
    valid: false,
    error: `Unknown network type: ${network}`,
  }
}

/**
 * GET /api/whitelist-addresses
 * List all whitelisted addresses for the authenticated user
 */
export const GET = withApiErrors(async (request: NextRequest) => {
  const authToken = request.headers.get('authorization')?.replace('Bearer ', '')
  const claims = await verifyAuthToken(authToken || '')
  if (!claims) {
    throw AppError.unauthorized()
  }

  const user = await prisma.user.findUnique({ where: { privyId: claims.userId } })
  if (!user) {
    throw AppError.notFound('User not found')
  }

  const whitelistAddresses = await prisma.whitelistAddress.findMany({
    where: { userId: user.id },
    orderBy: { createdAt: 'desc' },
  })

  return NextResponse.json({ whitelistAddresses }, { status: 200 })
})

/**
 * POST /api/whitelist-addresses
 * Create a new whitelisted address with activation cooldown
 */
export const POST = withApiErrors(async (request: NextRequest) => {
  const authToken = request.headers.get('authorization')?.replace('Bearer ', '')
  const claims = await verifyAuthToken(authToken || '')
  if (!claims) {
    throw AppError.unauthorized()
  }

  const user = await prisma.user.findUnique({ where: { privyId: claims.userId } })
  if (!user) {
    throw AppError.notFound('User not found')
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    throw AppError.badRequest('Invalid JSON body')
  }

  const parsed = createWhitelistAddressSchema.safeParse(body)
  if (!parsed.success) {
    throw new AppError(400, 'VALIDATION_FAILED', 'Invalid request body',
      parsed.error.flatten().fieldErrors as Record<string, unknown>)
  }

  const { label, address, network } = parsed.data

  const validation = validateAddressForNetwork(address, network)
  if (!validation.valid) {
    throw AppError.badRequest(validation.error ?? 'Invalid address')
  }

  const existing = await prisma.whitelistAddress.findFirst({
    where: {
      userId: user.id,
      address: address.trim(),
    },
  })

  if (existing) {
    throw AppError.conflict('This address is already whitelisted for your account', {
      addedAt: existing.createdAt.toISOString(),
    })
  }

  const now = new Date()
  const activatesAt = new Date(now.getTime() + WHITELIST_COOLDOWN_MS)

  let whitelistAddress
  try {
    whitelistAddress = await prisma.whitelistAddress.create({
      data: {
        userId: user.id,
        label,
        address: address.trim(),
        network,
        createdAt: now,
        activatesAt,
      },
    })
  } catch (error) {
    // Handle Prisma unique constraint errors
    if (error instanceof Error && error.message.includes('Unique constraint')) {
      throw AppError.conflict('This address is already whitelisted for your account')
    }
    throw error
  }

  return NextResponse.json(
    {
      id: whitelistAddress.id,
      label: whitelistAddress.label,
      address: whitelistAddress.address,
      network: whitelistAddress.network,
      createdAt: whitelistAddress.createdAt,
      activatesAt: whitelistAddress.activatesAt,
      message: `Address added successfully. It will become usable for withdrawals at ${activatesAt.toISOString()} (after ${WHITELIST_COOLDOWN_MS / 1000 / 60 / 60} hour cooldown).`,
    },
    { status: 201 }
  )
})
