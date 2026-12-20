import { randomUUID } from 'crypto'

// Request id propagation: middleware resolves or generates an
// `x-request-id`, echoes it on the response, and forwards it to route
// handlers via request headers so logs and outbound provider calls can be
// correlated.
//
// Incoming ids are accepted only when they are short, URL-safe tokens —
// anything oversized or containing unsafe characters is replaced with a
// generated id so the value can be safely echoed in headers and logs.

const REQUEST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/
const GENERATED_PREFIX = 'req_'

export function isValidRequestId(value: string): boolean {
  return REQUEST_ID_PATTERN.test(value)
}

/** Returns the incoming id when safe, otherwise null. */
export function sanitizeRequestId(raw: string | null | undefined): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  return isValidRequestId(trimmed) ? trimmed : null
}

/** Returns a valid incoming id or generates a new one. */
export function resolveRequestId(raw: string | null | undefined): string {
  return sanitizeRequestId(raw) ?? `${GENERATED_PREFIX}${randomUUID()}`
}

/** Headers to attach to outbound provider calls for correlation. */
export function requestIdHeader(requestId: string | null | undefined): Record<string, string> {
  return requestId ? { 'x-request-id': requestId } : {}
}
