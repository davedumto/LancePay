import { NextResponse } from 'next/server'

// Canonical REST error envelope. Every JSON error response from /api routes
// uses this shape so SDK and frontend consumers parse one structure:
//
//   { "error": { "code": "INVALID_CURSOR", "message": "...", "details": {...} } }
//
// `code` is a stable SCREAMING_SNAKE identifier clients can switch on;
// `details` is optional structured context (field errors, limits, etc.).
// The GraphQL gateway intentionally keeps the spec-compliant `errors` array
// and carries the same codes in `extensions.code` instead.
// Inbound webhook acknowledgements ({ received: true }) are exempt.

export interface ApiErrorPayload {
  code: string
  message: string
  details?: unknown
}

export function apiError(
  status: number,
  code: string,
  message: string,
  details?: unknown,
): NextResponse {
  const error: ApiErrorPayload = { code, message }
  if (details !== undefined) error.details = details
  return NextResponse.json({ error }, { status })
}

// Common codes shared across routes. Route-specific codes may be added
// locally, but these MUST NOT be renamed or reused for a different meaning.
export const API_ERROR_CODES = {
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  BAD_REQUEST: 'BAD_REQUEST',
  INVALID_CURSOR: 'INVALID_CURSOR',
  INVALID_LIMIT: 'INVALID_LIMIT',
  CONFLICT: 'CONFLICT',
  RATE_LIMITED: 'RATE_LIMITED',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const
