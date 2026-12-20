import { NextRequest, NextResponse } from 'next/server'
import { logger } from '@/lib/logger'
import { apiError, API_ERROR_CODES } from '@/lib/api-error'

export interface RouteMetadata {
  path: string
  method: 'get' | 'post' | 'put' | 'patch' | 'delete'
  summary: string
  description?: string
  tags: string[]
  parameters?: Array<{
    name: string
    in: 'query' | 'path' | 'header'
    required?: boolean
    schema: Record<string, unknown>
    description?: string
  }>
  requestBody?: {
    required?: boolean
    content: Record<string, { schema: Record<string, unknown> }>
  }
  responses: Record<
    string,
    {
      description: string
      content?: Record<string, { schema: Record<string, unknown> }>
      headers?: Record<string, { description: string; schema: Record<string, unknown> }>
    }
  >
  apiVersion?: string
}

/**
 * Canonical REST error envelope shared by all /api routes. See
 * lib/api-error.ts (server) and lib/api-fetch.ts (client); documented in
 * docs/API_ERRORS.md. `code` is a stable SCREAMING_SNAKE identifier.
 */
export const ERROR_ENVELOPE_SCHEMA = {
  type: 'object',
  required: ['error'],
  properties: {
    error: {
      type: 'object',
      required: ['code', 'message'],
      properties: {
        code: { type: 'string', example: 'INVALID_CURSOR' },
        message: { type: 'string', example: 'Invalid cursor' },
        details: { type: 'object', additionalProperties: true },
      },
    },
  },
} as const

const ERROR_RESPONSE = (description: string) => ({
  description,
  content: { 'application/json': { schema: ERROR_ENVELOPE_SCHEMA } },
})

/**
 * Standard 429 response shared by every rate-limited public endpoint.
 * X-RateLimit-Reset is epoch seconds; Retry-After is seconds until reset.
 */
const RATE_LIMIT_429_RESPONSE = {
  description: 'Rate limit exceeded',
  headers: {
    'X-RateLimit-Limit': {
      description: 'Maximum requests allowed in the current window',
      schema: { type: 'integer' },
    },
    'X-RateLimit-Remaining': {
      description: 'Requests remaining in the current window',
      schema: { type: 'integer' },
    },
    'X-RateLimit-Reset': {
      description: 'Epoch seconds at which the current window resets',
      schema: { type: 'integer' },
    },
    'X-RateLimit-Policy': {
      description: 'Identifier of the rate-limit policy that was applied',
      schema: { type: 'string' },
    },
    'Retry-After': {
      description: 'Seconds to wait before retrying',
      schema: { type: 'integer' },
    },
  },
  content: {
    'application/json': {
      schema: {
        type: 'object',
        properties: {
          error: {
            type: 'object',
            required: ['code', 'message'],
            properties: {
              code: { type: 'string', example: 'RATE_LIMITED' },
              message: { type: 'string' },
              details: { type: 'object', additionalProperties: true },
            },
          },
          limit: { type: 'integer' },
          remaining: { type: 'integer' },
          resetAt: { type: 'string', format: 'date-time' },
        },
      },
    },
  },
}

export const CANONICAL_PUBLIC_ROUTES: RouteMetadata[] = [
  {
    path: '/api/invoices',
    method: 'get',
    summary: 'List user invoices',
    tags: ['Invoices'],
    apiVersion: '2026-10-01',
    parameters: [
      { name: 'status', in: 'query', schema: { type: 'string' }, description: 'Filter by invoice status' },
      { name: 'limit', in: 'query', schema: { type: 'integer', default: 20 }, description: 'Page limit' },
    ],
    responses: {
      '200': { description: 'Invoices list retrieved successfully' },
      '400': ERROR_RESPONSE('Invalid limit or cursor'),
      '401': ERROR_RESPONSE('Unauthorized'),
    },
  },
  {
    path: '/api/invoices',
    method: 'post',
    summary: 'Create a new invoice',
    tags: ['Invoices'],
    apiVersion: '2026-10-01',
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['clientEmail', 'amount', 'currency'],
            properties: {
              clientEmail: { type: 'string', format: 'email' },
              amount: { type: 'number' },
              currency: { type: 'string', default: 'USDC' },
            },
          },
        },
      },
    },
    responses: {
      '201': { description: 'Invoice created' },
      '400': ERROR_RESPONSE('Invalid input'),
      '401': ERROR_RESPONSE('Unauthorized'),
    },
  },
  {
    path: '/api/withdrawals',
    method: 'get',
    summary: 'List withdrawals (cursor paginated)',
    tags: ['Withdrawals'],
    apiVersion: '2026-10-18',
    parameters: [
      { name: 'limit', in: 'query', schema: { type: 'integer', default: 20, maximum: 100 }, description: 'Page size (max 100)' },
      { name: 'cursor', in: 'query', schema: { type: 'string' }, description: 'Opaque nextCursor from the previous page' },
    ],
    responses: {
      '200': { description: 'Withdrawals page' },
      '400': ERROR_RESPONSE('Invalid limit or cursor (code INVALID_LIMIT / INVALID_CURSOR)'),
      '401': ERROR_RESPONSE('Unauthorized'),
      '404': ERROR_RESPONSE('User not found'),
    },
  },
  {
    path: '/api/transactions',
    method: 'get',
    summary: 'List transactions (cursor paginated)',
    tags: ['Transactions'],
    apiVersion: '2026-10-18',
    parameters: [
      { name: 'limit', in: 'query', schema: { type: 'integer', default: 20, maximum: 100 }, description: 'Page size (max 100)' },
      { name: 'cursor', in: 'query', schema: { type: 'string' }, description: 'Opaque nextCursor from the previous page' },
    ],
    responses: {
      '200': { description: 'Transactions page' },
      '400': ERROR_RESPONSE('Invalid limit or cursor (code INVALID_LIMIT / INVALID_CURSOR)'),
      '401': ERROR_RESPONSE('Unauthorized'),
      '404': ERROR_RESPONSE('User not found'),
    },
  },
  {
    path: '/api/withdrawals',
    method: 'post',
    summary: 'Initiate a fiat/crypto offramp withdrawal',
    tags: ['Withdrawals'],
    apiVersion: '2026-10-01',
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['amount', 'anchorId'],
            properties: {
              amount: { type: 'number' },
              anchorId: { type: 'string' },
            },
          },
        },
      },
    },
    responses: {
      '201': { description: 'Withdrawal initiated' },
      '400': ERROR_RESPONSE('Invalid withdrawal params'),
      '401': ERROR_RESPONSE('Unauthorized'),
      '403': ERROR_RESPONSE('KYC or sanctions screening required'),
      '404': ERROR_RESPONSE('User not found'),
      '409': ERROR_RESPONSE('Withdrawal already in progress (idempotency conflict)'),
    },
  },
  {
    path: '/api/stellar/trustlines/usdc/bootstrap',
    method: 'post',
    summary: 'Bootstrap USDC trustline with sponsored reserve',
    tags: ['Stellar'],
    apiVersion: '2026-10-18',
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['walletAddress'],
            properties: {
              walletAddress: { type: 'string' },
            },
          },
        },
      },
    },
    responses: {
      '201': { description: 'Trustline bootstrapped' },
      '400': ERROR_RESPONSE('Invalid input'),
      '401': ERROR_RESPONSE('Unauthorized'),
      '409': ERROR_RESPONSE('Trustline already active'),
    },
  },
  {
    path: '/api/graphql/persisted-queries',
    method: 'post',
    summary: 'Register a hash-based persisted GraphQL query',
    tags: ['GraphQL'],
    apiVersion: '2026-10-18',
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['appId', 'query'],
            properties: {
              appId: { type: 'string' },
              query: { type: 'string' },
              hash: { type: 'string' },
            },
          },
        },
      },
    },
    responses: {
      '201': { description: 'Query registered' },
      '400': ERROR_RESPONSE('Hash mismatch or depth exceeded'),
      '401': ERROR_RESPONSE('Unauthorized'),
    },
  },
]

/**
 * Deprecated namespace aliases. app/api/routes-b and app/api/routes-d are
 * legacy parallel namespaces; where a path overlaps a canonical top-level
 * route, the namespace file is a thin re-export of the canonical handler.
 * Clients must use the canonical paths — see docs/MODULES.md#api-namespaces.
 */
const DEPRECATED_NAMESPACE_ALIASES = [
  { alias: '/api/routes-b/bank-accounts', canonical: '/api/bank-accounts' },
  { alias: '/api/routes-b/clients/[id]/portal-sessions', canonical: '/api/clients/[id]/portal-sessions' },
  { alias: '/api/routes-b/contacts', canonical: '/api/contacts' },
  { alias: '/api/routes-b/contacts/[id]', canonical: '/api/contacts/[id]' },
  { alias: '/api/routes-b/credit-notes', canonical: '/api/credit-notes' },
  { alias: '/api/routes-b/credit-notes/[id]', canonical: '/api/credit-notes/[id]' },
  { alias: '/api/routes-b/discounts', canonical: '/api/discounts' },
  { alias: '/api/routes-b/discounts/[id]', canonical: '/api/discounts/[id]' },
  { alias: '/api/routes-b/disputes/[id]/messages', canonical: '/api/disputes/[id]/messages' },
  { alias: '/api/routes-b/income-verifications/[id]', canonical: '/api/income-verifications/[id]' },
  { alias: '/api/routes-b/invoices/[id]/attachments', canonical: '/api/invoices/[id]/attachments' },
  { alias: '/api/routes-b/invoices/[id]/public-link', canonical: '/api/invoices/[id]/public-link' },
  { alias: '/api/routes-b/invoices/[id]/refunds', canonical: '/api/invoices/[id]/refunds' },
  { alias: '/api/routes-b/push-subscriptions', canonical: '/api/push-subscriptions' },
  { alias: '/api/routes-b/quotes', canonical: '/api/quotes' },
  { alias: '/api/routes-b/quotes/[id]', canonical: '/api/quotes/[id]' },
  { alias: '/api/routes-b/quotes/[id]/convert', canonical: '/api/quotes/[id]/convert' },
  { alias: '/api/routes-b/snippets', canonical: '/api/snippets' },
  { alias: '/api/routes-b/subscriptions', canonical: '/api/subscriptions' },
  { alias: '/api/routes-b/subscriptions/[id]', canonical: '/api/subscriptions/[id]' },
  { alias: '/api/routes-b/subscriptions/[id]/cancel', canonical: '/api/subscriptions/[id]/cancel' },
  { alias: '/api/routes-b/time-entries', canonical: '/api/time-entries' },
  { alias: '/api/routes-d/admin/refunds/override', canonical: '/api/admin/refunds/override' },
  { alias: '/api/routes-d/admin/users/search', canonical: '/api/admin/users/search' },
  { alias: '/api/routes-d/api-keys', canonical: '/api/api-keys' },
  { alias: '/api/routes-d/api-keys/[id]', canonical: '/api/api-keys/[id]' },
  { alias: '/api/routes-d/api-keys/stale', canonical: '/api/api-keys/stale' },
  { alias: '/api/routes-d/integrations/plaid/accounts', canonical: '/api/integrations/plaid/accounts' },
  { alias: '/api/routes-d/kyc-applications/review-queue', canonical: '/api/kyc-applications/review-queue' },
  { alias: '/api/routes-d/kyc-applications/sla-breaches', canonical: '/api/kyc-applications/sla-breaches' },
]

export function buildOpenApiSpec(version = '2026-10-18'): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {}

  // Filter routes if prior stable version requested
  const filteredRoutes = CANONICAL_PUBLIC_ROUTES.filter((r) => {
    if (!r.apiVersion) return true
    return r.apiVersion <= version || version === 'latest'
  })

  for (const route of filteredRoutes) {
    if (!paths[route.path]) {
      paths[route.path] = {}
    }
    paths[route.path][route.method] = {
      summary: route.summary,
      description: route.description,
      tags: route.tags,
      parameters: route.parameters,
      requestBody: route.requestBody,
      responses: { '429': RATE_LIMIT_429_RESPONSE, ...route.responses },
    }
  }

  return {
    openapi: '3.1.0',
    info: {
      title: 'LancePay Public API',
      version,
      description:
        'Canonical OpenAPI 3.1 specification for LancePay developer platform, SDKs, and payment services. ' +
        'Rate-limited endpoints return 429 with X-RateLimit-Limit, X-RateLimit-Remaining, ' +
        'X-RateLimit-Reset (epoch seconds), X-RateLimit-Policy and Retry-After headers; ' +
        'the same headers are also sent on successful responses.',
      contact: {
        name: 'LancePay Support',
        url: 'https://lancepay.com/support',
      },
    },
    servers: [
      {
        url: 'https://api.lancepay.com',
        description: 'Production Gateway',
      },
      {
        url: 'https://sandbox.api.lancepay.com',
        description: 'Developer Sandbox',
      },
    ],
    paths,
    'x-deprecated-api-aliases': DEPRECATED_NAMESPACE_ALIASES,
    components: {
      schemas: {
        ErrorEnvelope: ERROR_ENVELOPE_SCHEMA,
      },
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
        },
        apiKeyAuth: {
          type: 'apiKey',
          in: 'header',
          name: 'x-api-key',
        },
      },
    },
  }
}

export function computeSpecHash(spec: Record<string, unknown>): string {
  const json = JSON.stringify(spec)
  return crypto.createHash('sha256').update(json, 'utf8').digest('hex')
}
import {
  buildOpenApiSpec,
  computeSpecHash,
  PUBLIC_API_ROUTES,
} from '@/lib/openapi'

// Backwards-compatible alias: the public route table is now declared as
// PublicRoute[] (path -> operations[]) in lib/openapi.ts.
export const CANONICAL_PUBLIC_ROUTES = PUBLIC_API_ROUTES.flatMap((route) =>
  route.operations.map((op) => ({ path: route.path, ...op })),
)

export { buildOpenApiSpec, computeSpecHash }

/**
 * GET /api/openapi.json
 *
 * Serves the canonical OpenAPI 3.1 specification. Request bodies are
 * generated from the zod schemas in lib/validations.ts via
 * @asteasolutions/zod-to-openapi; error responses use the canonical
 * { error: { code, message, details? } } envelope.
 * - Supports ?version= query parameter to request prior API specs.
 * - Sets cache headers and ETag tied to build-time spec hash.
 */
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url)
    const versionParam = searchParams.get('version')?.trim() || '2026-10-18'

    const spec = buildOpenApiSpec(versionParam)
    const specHash = computeSpecHash(spec)
    const etag = `"${specHash}"`

    // Conditional check for 304 Not Modified
    const clientEtag = request.headers.get('if-none-match')?.trim()
    if (clientEtag && (clientEtag === etag || clientEtag === specHash)) {
      return new NextResponse(null, {
        status: 304,
        headers: {
          ETag: etag,
          'Cache-Control': 'public, max-age=86400, stale-while-revalidate=3600',
        },
      })
    }

    return NextResponse.json(spec, {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        ETag: etag,
        'Cache-Control': 'public, max-age=86400, stale-while-revalidate=3600',
      },
    })
  } catch (error) {
    logger.error({ err: error }, 'GET /api/openapi.json error')
    return apiError(500, API_ERROR_CODES.INTERNAL_ERROR, 'Failed to generate OpenAPI specification')
  }
}
