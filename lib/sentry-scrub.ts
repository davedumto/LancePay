// Sentry event scrubbing: strips credentials, bank account numbers, wallet
// secrets and email addresses from events before they leave the process.
// Kept dependency-free so it can be unit tested without the SDK.

export const SENTRY_REDACTED = '[Redacted]'

// Header names that must never reach Sentry.
const SENSITIVE_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'api-key',
  'x-yc-signature',
  'moonpay-signature',
  'moonpay-signature-v2',
  'svix-signature',
  'signature',
])

// Object keys whose values are credentials, account numbers or wallet
// material. Matched case-insensitively.
const SENSITIVE_KEY_RE =
  /(authorization|cookie|api[-_]?key|access[-_]?token|refresh[-_]?token|id[-_]?token|secret|client[-_]?secret|webhook[-_]?secret|private[-_]?key|password|passwd|seed|mnemonic|account[-_]?number|accountnumber|routing[-_]?number|sort[-_]?code|iban|card[-_]?number|cvv|two[-_]?factor|otp|bearer)/i

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Recursively redacts sensitive keys and email addresses in any value. */
export function scrubValue(value: unknown): unknown {
  if (typeof value === 'string') {
    return value.replace(EMAIL_RE, '[email]')
  }
  if (Array.isArray(value)) {
    return value.map(scrubValue)
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {}
    for (const [key, nested] of Object.entries(value)) {
      if (SENSITIVE_HEADERS.has(key.toLowerCase()) || SENSITIVE_KEY_RE.test(key)) {
        out[key] = SENTRY_REDACTED
      } else {
        out[key] = scrubValue(nested)
      }
    }
    return out
  }
  return value
}

export interface SentryEventLike {
  request?: {
    url?: string
    headers?: Record<string, string>
    data?: unknown
  }
  transaction?: string
  tags?: Record<string, string>
  extra?: Record<string, unknown>
  contexts?: Record<string, unknown>
  user?: Record<string, unknown>
  breadcrumbs?: unknown[]
  exception?: unknown
  message?: string
  [key: string]: unknown
}

/**
 * Scrubs a Sentry event in place and returns it. Removes sensitive headers,
 * credentials, account numbers, wallet secrets and email addresses, then
 * tags the event with the propagated request id and route name.
 */
export function scrubSentryEvent<T extends SentryEventLike>(event: T): T {
  // Headers first: redact sensitive header values, keep the rest.
  const headers = event.request?.headers
  if (headers && typeof headers === 'object') {
    for (const key of Object.keys(headers)) {
      if (SENSITIVE_HEADERS.has(key.toLowerCase())) {
        headers[key] = SENTRY_REDACTED
      }
    }
  }

  // Deep-scrub the remaining event payload.
  const scrubbed = scrubValue(event) as T

  // Tag with request id (propagated by middleware as x-request-id) and route.
  const requestId = headers?.['x-request-id'] ?? headers?.['X-Request-Id']
  const route =
    scrubbed.transaction ??
    (typeof scrubbed.request?.url === 'string'
      ? scrubbed.request.url.split('?')[0]
      : undefined)

  scrubbed.tags = {
    ...(scrubbed.tags ?? {}),
    ...(requestId ? { requestId } : {}),
    ...(route ? { route } : {}),
  }

  return scrubbed
}
