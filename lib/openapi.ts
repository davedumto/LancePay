import crypto from 'crypto'
import { z } from 'zod'
import {
  OpenAPIRegistry,
  OpenApiGeneratorV31,
  extendZodWithOpenApi,
} from '@asteasolutions/zod-to-openapi'
import {
  createInvoiceSchema,
  addBankAccountSchema,
  createApiKeySchema,
  createSubscriptionSchema,
  createTaxRateSchema,
  convertTimeEntriesSchema,
  createWhitelistAddressSchema,
} from './validations'

// OpenAPI document generation.
//
// Request bodies are generated from the zod schemas in lib/validations.ts via
// @asteasolutions/zod-to-openapi — the same schemas the route handlers
// safeParse against — so documented request shapes cannot drift from what
// the API accepts. Route metadata (paths, methods, params, responses) is
// declared in PUBLIC_API_ROUTES below; tests/api-openapi-spec.test.ts checks
// every documented operation against the real route handlers in both
// directions.

extendZodWithOpenApi(z)

/** Canonical REST error envelope — see lib/api-error.ts shape documented in docs. */
const ERROR_ENVELOPE_SCHEMA = {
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

export interface OpenApiParameter {
  name: string
  in: 'query' | 'path' | 'header'
  required?: boolean
  schema: Record<string, unknown>
  description?: string
}

export interface OpenApiResponse {
  description: string
  content?: Record<string, { schema: Record<string, unknown> }>
  headers?: Record<string, { description: string; schema: Record<string, unknown> }>
}

export interface PublicRouteOperation {
  method: 'get' | 'post' | 'put' | 'patch' | 'delete'
  summary: string
  description?: string
  tags: string[]
  parameters?: OpenApiParameter[]
  /** Name of the zod-derived component schema for the JSON request body. */
  requestSchema?: string
  /** Inline request body for routes without a lib/validations.ts schema. */
  requestBody?: {
    required?: boolean
    content: Record<string, { schema: Record<string, unknown> }>
  }
  responses: Record<string, OpenApiResponse>
  apiVersion?: string
}

export interface PublicRoute {
  path: string
  operations: PublicRouteOperation[]
}

const JSON_CONTENT = (schema: Record<string, unknown>) => ({
  'application/json': { schema },
})

const LIMIT_PARAM: OpenApiParameter = {
  name: 'limit',
  in: 'query',
  schema: { type: 'integer', default: 20, maximum: 100 },
  description: 'Page size (max 100)',
}
const CURSOR_PARAM: OpenApiParameter = {
  name: 'cursor',
  in: 'query',
  schema: { type: 'string' },
  description: 'Opaque nextCursor from the previous page',
}

const STANDARD_ERROR_RESPONSES = {
  '400': ERROR_RESPONSE('Invalid request'),
  '401': ERROR_RESPONSE('Unauthorized'),
}

/**
 * The public API surface documented by /api/openapi.json. Every operation
 * listed here MUST have a matching exported handler in
 * app/api/<path>/route.ts — enforced by tests/api-openapi-spec.test.ts.
 */
export const PUBLIC_API_ROUTES: PublicRoute[] = [
  {
    path: '/api/invoices',
    operations: [
      {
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
        method: 'post',
        summary: 'Create a new invoice',
        tags: ['Invoices'],
        apiVersion: '2026-10-01',
        requestSchema: 'CreateInvoiceRequest',
        responses: {
          '201': { description: 'Invoice created' },
          '400': ERROR_RESPONSE('Invalid input (zod validation failed)'),
          '401': ERROR_RESPONSE('Unauthorized'),
        },
      },
    ],
  },
  {
    path: '/api/withdrawals',
    operations: [
      {
        method: 'get',
        summary: 'List withdrawals (cursor paginated)',
        tags: ['Withdrawals'],
        apiVersion: '2026-10-18',
        parameters: [LIMIT_PARAM, CURSOR_PARAM],
        responses: {
          '200': { description: 'Withdrawals page' },
          '400': ERROR_RESPONSE('Invalid limit or cursor'),
          '401': ERROR_RESPONSE('Unauthorized'),
          '404': ERROR_RESPONSE('User not found'),
        },
      },
      {
        method: 'post',
        summary: 'Initiate a fiat/crypto offramp withdrawal',
        tags: ['Withdrawals'],
        apiVersion: '2026-10-01',
        requestBody: {
          required: true,
          content: JSON_CONTENT({
            type: 'object',
            required: ['amount', 'bankAccountId'],
            properties: {
              amount: { type: 'number', exclusiveMinimum: 0 },
              bankAccountId: { type: 'string' },
              code: { type: 'string', description: '2FA code when required' },
              idempotencyKey: { type: 'string' },
            },
          }),
        },
        responses: {
          '201': { description: 'Withdrawal initiated' },
          '400': ERROR_RESPONSE('Invalid withdrawal params'),
          '401': ERROR_RESPONSE('Unauthorized or missing 2FA code'),
          '403': ERROR_RESPONSE('KYC or sanctions screening required'),
          '404': ERROR_RESPONSE('User not found'),
          '409': ERROR_RESPONSE('Withdrawal already in progress'),
        },
      },
    ],
  },
  {
    path: '/api/transactions',
    operations: [
      {
        method: 'get',
        summary: 'List transactions (cursor paginated)',
        tags: ['Transactions'],
        apiVersion: '2026-10-18',
        parameters: [LIMIT_PARAM, CURSOR_PARAM],
        responses: {
          '200': { description: 'Transactions page' },
          '400': ERROR_RESPONSE('Invalid limit or cursor'),
          '401': ERROR_RESPONSE('Unauthorized'),
          '404': ERROR_RESPONSE('User not found'),
        },
      },
    ],
  },
  {
    path: '/api/bank-accounts',
    operations: [
      {
        method: 'get',
        summary: 'List linked bank accounts',
        tags: ['Bank Accounts'],
        apiVersion: '2026-10-18',
        responses: {
          '200': { description: 'Bank accounts list' },
          '401': ERROR_RESPONSE('Unauthorized'),
          '404': ERROR_RESPONSE('User not found'),
        },
      },
      {
        method: 'post',
        summary: 'Link a new bank account',
        tags: ['Bank Accounts'],
        apiVersion: '2026-10-18',
        requestSchema: 'AddBankAccountRequest',
        responses: {
          '201': { description: 'Bank account linked' },
          '400': ERROR_RESPONSE('Invalid bank code or account number'),
          '401': ERROR_RESPONSE('Unauthorized'),
          '409': ERROR_RESPONSE('Bank account already linked'),
        },
      },
    ],
  },
  {
    path: '/api/api-keys',
    operations: [
      {
        method: 'get',
        summary: 'List API keys',
        tags: ['API Keys'],
        apiVersion: '2026-10-18',
        responses: {
          '200': { description: 'API keys list' },
          '401': ERROR_RESPONSE('Unauthorized'),
        },
      },
      {
        method: 'post',
        summary: 'Create an API key',
        tags: ['API Keys'],
        apiVersion: '2026-10-18',
        requestSchema: 'CreateApiKeyRequest',
        responses: {
          '201': { description: 'API key created (secret returned once)' },
          '400': ERROR_RESPONSE('Invalid input'),
          '401': ERROR_RESPONSE('Unauthorized'),
        },
      },
    ],
  },
  {
    path: '/api/subscriptions',
    operations: [
      {
        method: 'get',
        summary: 'List subscriptions',
        tags: ['Subscriptions'],
        apiVersion: '2026-10-18',
        responses: {
          '200': { description: 'Subscriptions list' },
          '401': ERROR_RESPONSE('Unauthorized'),
        },
      },
      {
        method: 'post',
        summary: 'Create a subscription',
        tags: ['Subscriptions'],
        apiVersion: '2026-10-18',
        requestSchema: 'CreateSubscriptionRequest',
        responses: {
          '201': { description: 'Subscription created' },
          '400': ERROR_RESPONSE('Invalid input'),
          '401': ERROR_RESPONSE('Unauthorized'),
        },
      },
    ],
  },
  {
    path: '/api/tax-rates',
    operations: [
      {
        method: 'get',
        summary: 'List tax rates',
        tags: ['Tax'],
        apiVersion: '2026-10-18',
        responses: {
          '200': { description: 'Tax rates list' },
          '401': ERROR_RESPONSE('Unauthorized'),
        },
      },
      {
        method: 'post',
        summary: 'Create a tax rate',
        tags: ['Tax'],
        apiVersion: '2026-10-18',
        requestSchema: 'CreateTaxRateRequest',
        responses: {
          '201': { description: 'Tax rate created' },
          '400': ERROR_RESPONSE('Invalid input'),
          '401': ERROR_RESPONSE('Unauthorized'),
        },
      },
    ],
  },
  {
    path: '/api/time-entries/convert-to-invoice',
    operations: [
      {
        method: 'post',
        summary: 'Convert time entries into an invoice',
        tags: ['Time Tracking'],
        apiVersion: '2026-10-18',
        requestSchema: 'ConvertTimeEntriesRequest',
        responses: {
          '201': { description: 'Invoice created from time entries' },
          '400': ERROR_RESPONSE('Invalid input'),
          '401': ERROR_RESPONSE('Unauthorized'),
        },
      },
    ],
  },
  {
    path: '/api/whitelist-addresses',
    operations: [
      {
        method: 'get',
        summary: 'List whitelisted payout addresses',
        tags: ['Whitelist'],
        apiVersion: '2026-10-18',
        responses: {
          '200': { description: 'Whitelisted addresses list' },
          '401': ERROR_RESPONSE('Unauthorized'),
        },
      },
      {
        method: 'post',
        summary: 'Whitelist a payout address',
        tags: ['Whitelist'],
        apiVersion: '2026-10-18',
        requestSchema: 'CreateWhitelistAddressRequest',
        responses: {
          '201': { description: 'Address whitelisted' },
          '400': ERROR_RESPONSE('Invalid input'),
          '401': ERROR_RESPONSE('Unauthorized'),
        },
      },
    ],
  },
  {
    path: '/api/stellar/trustlines/usdc/bootstrap',
    operations: [
      {
        method: 'post',
        summary: 'Bootstrap USDC trustline with sponsored reserve',
        tags: ['Stellar'],
        apiVersion: '2026-10-18',
        requestBody: {
          required: true,
          content: JSON_CONTENT({
            type: 'object',
            required: ['walletAddress'],
            properties: { walletAddress: { type: 'string' } },
          }),
        },
        responses: {
          '201': { description: 'Trustline bootstrapped' },
          '400': ERROR_RESPONSE('Invalid input'),
          '401': ERROR_RESPONSE('Unauthorized'),
          '409': ERROR_RESPONSE('Trustline already active'),
        },
      },
    ],
  },
  {
    path: '/api/graphql/persisted-queries',
    operations: [
      {
        method: 'post',
        summary: 'Register a hash-based persisted GraphQL query',
        tags: ['GraphQL'],
        apiVersion: '2026-10-18',
        requestBody: {
          required: true,
          content: JSON_CONTENT({
            type: 'object',
            required: ['appId', 'query'],
            properties: {
              appId: { type: 'string' },
              query: { type: 'string' },
              hash: { type: 'string' },
            },
          }),
        },
        responses: {
          '201': { description: 'Query registered' },
          '400': ERROR_RESPONSE('Hash mismatch or depth exceeded'),
          '401': ERROR_RESPONSE('Unauthorized'),
        },
      },
    ],
  },
]

/** zod schema (lib/validations.ts) -> OpenAPI component name. */
const ZOD_COMPONENT_SCHEMAS: Array<[string, z.ZodTypeAny]> = [
  ['CreateInvoiceRequest', createInvoiceSchema],
  ['AddBankAccountRequest', addBankAccountSchema],
  ['CreateApiKeyRequest', createApiKeySchema],
  ['CreateSubscriptionRequest', createSubscriptionSchema],
  ['CreateTaxRateRequest', createTaxRateSchema],
  ['ConvertTimeEntriesRequest', convertTimeEntriesSchema],
  ['CreateWhitelistAddressRequest', createWhitelistAddressSchema],
]

function buildZodComponents(): Record<string, Record<string, unknown>> {
  const registry = new OpenAPIRegistry()
  for (const [name, schema] of ZOD_COMPONENT_SCHEMAS) {
    registry.register(name, schema)
  }
  const generator = new OpenApiGeneratorV31(registry.definitions)
  const { components } = generator.generateComponents()
  return (components?.schemas ?? {}) as Record<string, Record<string, unknown>>
}

export function buildOpenApiSpec(version = '2026-10-18'): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {}
  const zodSchemas = buildZodComponents()

  for (const route of PUBLIC_API_ROUTES) {
    for (const op of route.operations) {
      // Filter routes if a prior stable version was requested
      if (op.apiVersion && !(op.apiVersion <= version || version === 'latest')) {
        continue
      }
      paths[route.path] ??= {}
      const requestBody = op.requestSchema
        ? {
            required: true,
            content: JSON_CONTENT({ $ref: `#/components/schemas/${op.requestSchema}` }),
          }
        : op.requestBody
      paths[route.path][op.method] = {
        summary: op.summary,
        description: op.description,
        tags: op.tags,
        parameters: op.parameters,
        ...(requestBody ? { requestBody } : {}),
        responses: { '429': RATE_LIMIT_429_RESPONSE, ...op.responses },
      }
    }
  }

  return {
    openapi: '3.1.0',
    info: {
      title: 'LancePay Public API',
      version,
      description:
        'Canonical OpenAPI 3.1 specification for LancePay developer platform, SDKs, and payment services. ' +
        'Request bodies are generated from the zod schemas in lib/validations.ts. ' +
        'Error responses use the canonical envelope { error: { code, message, details? } }. ' +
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
    // Public API routes accept either a Privy session bearer token or an
    // x-api-key header (see lib/auth.ts).
    security: [{ bearerAuth: [] }, { apiKeyAuth: [] }],
    paths,
    components: {
      schemas: {
        ...zodSchemas,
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
