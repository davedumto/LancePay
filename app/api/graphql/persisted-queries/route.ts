import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/db'
import { logger } from '@/lib/logger'
import { verifyAuthToken } from '@/lib/auth'
import { invalidatePersistedQuery } from '@/lib/persisted-queries'
import {
  computePersistedQueryHash,
  normalizePersistedQuery,
  registerPersistedQuery,
} from '@/lib/persisted-queries'
import { isAdmin } from '@/lib/authorization'
import {
  DEFAULT_MAX_BODY_BYTES,
  isPayloadTooLarge,
  payloadTooLargeResponse,
  readJsonBody,
} from '@/lib/request-body'
import { AppError, withApiErrors } from '@/lib/app-error'

export type GatewayTier = 'free' | 'starter' | 'pro' | 'enterprise'

export const GATEWAY_TIER_LIMITS: Record<GatewayTier, { maxDepth: number; maxComplexity: number }> = {
  free: { maxDepth: 5, maxComplexity: 50 },
  starter: { maxDepth: 8, maxComplexity: 100 },
  pro: { maxDepth: 15, maxComplexity: 300 },
  enterprise: { maxDepth: 25, maxComplexity: 1000 },
}

const registerPersistedQuerySchema = z.object({
  appId: z.string().trim().min(1, 'appId is required'),
  query: z.string().trim().min(1, 'query is required'),
  hash: z.string().trim().min(1).optional(),
  tier: z.enum(['free', 'starter', 'pro', 'enterprise']).optional(),
})

// Normalization + hashing live in lib/persisted-queries so registration
// and lookup enforce the same rule: SHA-256 of the normalized query.
export function normalizeQuery(query: string): string {
  return normalizePersistedQuery(query)
}

export function computeSha256(content: string): string {
  return computePersistedQueryHash(content)
}

export function computeQueryMetrics(query: string): { depth: number; complexity: number } {
  const normalized = normalizeQuery(query)
  let depth = 0
  let maxDepth = 0
  let complexity = 0

  for (let i = 0; i < normalized.length; i++) {
    const char = normalized[i]
    if (char === '{') {
      depth++
      if (depth > maxDepth) maxDepth = depth
    } else if (char === '}') {
      if (depth > 0) depth--
    }
  }

  const words = normalized
    .replace(/[{}():,$!@]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)

  const nonFieldKeywords = new Set([
    'query',
    'mutation',
    'subscription',
    'fragment',
    'on',
    'true',
    'false',
    'null',
  ])

  for (const w of words) {
    if (!nonFieldKeywords.has(w)) {
      complexity++
    }
  }

  return { depth: maxDepth, complexity: Math.max(complexity, 1) }
}

async function resolveCallerTier(request: NextRequest, bodyTier?: string): Promise<GatewayTier> {
  if (bodyTier && bodyTier in GATEWAY_TIER_LIMITS) {
    return bodyTier as GatewayTier
  }

  const headerTier = request.headers.get('x-gateway-tier')?.toLowerCase()
  if (headerTier && headerTier in GATEWAY_TIER_LIMITS) {
    return headerTier as GatewayTier
  }

  const authToken = request.headers.get('authorization')?.replace('Bearer ', '')
  if (authToken) {
    const claims = await verifyAuthToken(authToken)
    if (claims?.userId) {
      const user = await prisma.user.findUnique({
        where: { privyId: claims.userId },
        select: {
          role: true,
        },
      })
      if (user ? isAdmin(user) : false) return 'enterprise'
    }
  }

  return 'free'
}

/**
 * POST /api/graphql/persisted-queries
 *
 * Registers a hash-based persisted query for a developer app.
 * - Computes SHA256 of the normalized query and rejects hash mismatches.
 * - Rejects queries whose depth or complexity exceeds the gateway thresholds for caller's tier.
 * - Stores the registration keyed by developer app + hash.
 */
export const POST = withApiErrors(async (request: NextRequest) => {
    let body: unknown
    try {
      body = await readJsonBody(request, DEFAULT_MAX_BODY_BYTES)
    } catch (error) {
      if (isPayloadTooLarge(error)) return payloadTooLargeResponse()
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
    }

    const parsed = registerPersistedQuerySchema.safeParse(body)
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Invalid request body',
        parsed.error.flatten().fieldErrors as Record<string, unknown>)
    }

    const { appId, query, hash: callerHash, tier: bodyTier } = parsed.data
    const normalized = normalizeQuery(query)
    if (!normalized || normalized.length === 0) {
      throw AppError.badRequest('Query body cannot be empty')
    }

    const computedHash = computeSha256(normalized)

    if (callerHash && callerHash.toLowerCase() !== computedHash.toLowerCase()) {
      throw new AppError(400, 'HASH_MISMATCH',
        `Query hash mismatch: expected ${callerHash}, computed ${computedHash}`, undefined,
        { expected: callerHash, computed: computedHash })
    }

    const tier = await resolveCallerTier(request, bodyTier)
    const limits = GATEWAY_TIER_LIMITS[tier]
    const { depth, complexity } = computeQueryMetrics(query)

    if (depth > limits.maxDepth) {
      throw new AppError(400, 'GATEWAY_DEPTH_EXCEEDED',
        `Query depth ${depth} exceeds maximum allowed depth of ${limits.maxDepth} for tier ${tier}`, undefined,
        { depth, maxDepth: limits.maxDepth, tier })
    }

    if (complexity > limits.maxComplexity) {
      throw new AppError(400, 'GATEWAY_COMPLEXITY_EXCEEDED',
        `Query complexity ${complexity} exceeds maximum allowed complexity of ${limits.maxComplexity} for tier ${tier}`, undefined,
        { complexity, maxComplexity: limits.maxComplexity, tier })
    }

    // Keyed by developer app + hash so same query text under different app is distinct
    const existing = await prisma.persistedQuery.findUnique({
      where: {
        appId_hash: {
          appId,
          hash: computedHash,
        },
      },
    })

    if (existing) {
      // Populate the in-process lookup store so GET /api/graphql can
      // resolve this hash without a restart. Best-effort: the Prisma row
      // is authoritative, so a store conflict must not fail the request.
      try {
        registerPersistedQuery(appId, existing.hash, existing.query)
      } catch (error) {
        logger.warn({ err: error, appId, hash: existing.hash }, 'Failed to seed persisted query store')
      }
      return NextResponse.json(
        {
          persistedQuery: existing,
          alreadyRegistered: true,
          message: 'Query already registered for this developer app',
        },
        { status: 200 },
      )
    }

    const persistedQuery = await prisma.persistedQuery.create({
      data: {
        appId,
        hash: computedHash,
        query,
        normalized,
        depth,
        complexity,
      },
    })

    // Keep the read-through cache coherent with direct Prisma writes.
    invalidatePersistedQuery(appId, computedHash)
    // Populate the in-process lookup store (hash already verified above).
    // Best-effort for the same reason as the existing-row path.
    try {
      registerPersistedQuery(appId, computedHash, query)
    } catch (error) {
      logger.warn({ err: error, appId, hash: computedHash }, 'Failed to seed persisted query store')
    }

    logger.info(
      { appId, hash: computedHash, depth, complexity, tier },
      'Persisted query registered',
    )

    return NextResponse.json(
      {
        persistedQuery,
        alreadyRegistered: false,
      },
      { status: 201 },
    )
})
