// Client-side fetch helper for the canonical REST error envelope
// ({ error: { code, message, details? } }). Isomorphic: safe to import from
// client components. See lib/api-error.ts for the server-side producer and
// docs/API_ERRORS.md for the contract.

export interface ApiErrorBody {
  code?: string
  message?: string
  details?: unknown
}

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly details?: unknown

  constructor(status: number, body: ApiErrorBody, fallback = 'Request failed') {
    super(body.message || fallback)
    this.name = 'ApiError'
    this.status = status
    this.code = body.code || 'UNKNOWN'
    this.details = body.details
  }
}

/**
 * Normalizes an error payload into { code, message, details }. Accepts the
 * canonical envelope, the legacy { error: "string" } shape, and the GraphQL
 * { errors: [{ message, extensions }] } shape so callers handle all three.
 */
export function parseApiErrorBody(body: unknown): ApiErrorBody {
  if (typeof body !== 'object' || body === null) return {}
  const record = body as Record<string, unknown>

  // Canonical REST envelope: { error: { code, message, details } }
  const error = record.error
  if (typeof error === 'object' && error !== null && !Array.isArray(error)) {
    return error as ApiErrorBody
  }
  // Legacy REST shape: { error: "message" }
  if (typeof error === 'string' && error.length > 0) {
    return { code: 'UNKNOWN', message: error }
  }
  // GraphQL shape: { errors: [{ message, extensions: { code } }] }
  if (Array.isArray(record.errors) && record.errors.length > 0) {
    const first = record.errors[0] as Record<string, unknown>
    const extensions = first?.extensions as Record<string, unknown> | undefined
    return {
      code: typeof extensions?.code === 'string' ? extensions.code : 'GRAPHQL_ERROR',
      message: typeof first?.message === 'string' ? first.message : 'GraphQL error',
    }
  }
  return {}
}

/**
 * Drop-in replacement for `fetch` against first-party /api routes. Parses
 * JSON, throws ApiError on non-2xx responses, and returns the decoded body
 * on success. Pass the same arguments you would pass to fetch.
 */
export async function apiFetch<T = unknown>(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<T> {
  const res = await fetch(input, init)
  const text = await res.text()
  let body: unknown = null
  if (text) {
    try {
      body = JSON.parse(text)
    } catch {
      body = null
    }
  }
  if (!res.ok) {
    throw new ApiError(res.status, parseApiErrorBody(body), `HTTP ${res.status}`)
  }
  return body as T
}
