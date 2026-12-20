import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { verifyAuthToken } from '@/lib/auth'
import { generateToken, hashToken } from '@/lib/crypto'
import { createApiKeySchema } from '@/lib/validations'
import { AppError, withApiErrors } from '@/lib/app-error'

/**
 * GET /api/api-keys
 * List all API keys for the authenticated user.
 * Returns only safe fields (never includes hashedKey or raw key).
 */
export const GET = withApiErrors(async (request: NextRequest) => {
  const authToken = request.headers.get('authorization')?.replace('Bearer ', '')
  const claims = await verifyAuthToken(authToken || '')

  if (!claims) {
    throw AppError.unauthorized()
  }

  const user = await prisma.user.findUnique({
    where: { privyId: claims.userId },
  })

  if (!user) {
    throw AppError.notFound('User not found')
  }

  const apiKeys = await prisma.apiKey.findMany({
    where: { userId: user.id },
    select: {
      id: true,
      name: true,
      keyHint: true,
      isActive: true,
      lastUsedAt: true,
      createdAt: true,
      updatedAt: true,
      // Explicitly exclude: hashedKey
    },
    orderBy: { createdAt: 'desc' },
  })

  return NextResponse.json({ apiKeys }, { status: 200 })
})

/**
 * POST /api/api-keys
 * Create a new API key for the authenticated user.
 *
 * Generation & Storage Flow:
 * 1. Generate a raw key using crypto.randomBytes(32) → 64-char hex string
 * 2. Hash the raw key using SHA256 to produce hashedKey
 * 3. Derive keyHint as the last 6 characters of the raw key
 * 4. Store only hashedKey and keyHint (never store raw key)
 * 5. Return raw key exactly once in the response; caller must save it immediately
 *
 * Raw Key Format: 64-character hexadecimal string (256 bits of entropy)
 * keyHint Format: Last 6 hex characters of raw key (enables safe list display)
 */
export const POST = withApiErrors(async (request: NextRequest) => {
  const authToken = request.headers.get('authorization')?.replace('Bearer ', '')
  const claims = await verifyAuthToken(authToken || '')

  if (!claims) {
    throw AppError.unauthorized()
  }

  const user = await prisma.user.findUnique({
    where: { privyId: claims.userId },
  })

  if (!user) {
    throw AppError.notFound('User not found')
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    throw AppError.badRequest('Invalid request body')
  }

  const validationResult = createApiKeySchema.safeParse(body)
  if (!validationResult.success) {
    throw new AppError(400, 'VALIDATION_FAILED', 'Validation failed',
      validationResult.error.flatten().fieldErrors as Record<string, unknown>)
  }

  const { name } = validationResult.data

  // Generate raw key (64-char hex, 256 bits of entropy)
  const rawKey = generateToken()

  // Hash the raw key for storage
  const hashedKey = hashToken(rawKey)

  // Derive keyHint from the last 6 characters of raw key
  const keyHint = rawKey.slice(-6)

  const apiKey = await prisma.apiKey.create({
    data: {
      userId: user.id,
      name,
      keyHint,
      hashedKey,
      isActive: true, // Default to active
    },
  })

  // Return the raw key exactly once; it will never be recoverable after this
  return NextResponse.json(
    {
      id: apiKey.id,
      name: apiKey.name,
      keyHint: apiKey.keyHint,
      isActive: apiKey.isActive,
      createdAt: apiKey.createdAt,
      updatedAt: apiKey.updatedAt,
      // Raw key returned exactly once - caller must save immediately
      rawKey,
    },
    { status: 201 }
  )
})
