import { NextResponse } from 'next/server'
import { logger } from '@/lib/logger'

// Shared API error type and handler wrapper.
//
// Route handlers should express expected failures as `throw new AppError(...)`
// (or return `appError(...)`) inside a handler wrapped with `withApiErrors`.
// This replaces ad hoc `NextResponse.json({ error }, { status })` literals so
// status codes, the `code` field, and unexpected-exception handling are
// consistent across routes.
//
// Response shape (backwards compatible — `error` stays a string):
//   { "error": "<message>", "code": "<MACHINE_CODE>", "details"?: {...} }

export type AppErrorCode =
  | 'BAD_REQUEST'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'UNPROCESSABLE_ENTITY'
  | 'RATE_LIMITED'
  | 'INTERNAL_ERROR'
  | 'UPSTREAM_ERROR'
  | (string & {})

export class AppError extends Error {
  readonly statusCode: number
  readonly code: AppErrorCode
  readonly details?: Record<string, unknown>
  /** Extra top-level response fields (e.g. `depth`, `computed`). */
  readonly extras?: Record<string, unknown>

  constructor(
    statusCode: number,
    code: AppErrorCode,
    message: string,
    details?: Record<string, unknown>,
    extras?: Record<string, unknown>,
  ) {
    super(message)
    this.name = 'AppError'
    this.statusCode = statusCode
    this.code = code
    this.details = details
    this.extras = extras
  }

  static badRequest(message: string, details?: Record<string, unknown>) {
    return new AppError(400, 'BAD_REQUEST', message, details)
  }
  static unauthorized(message = 'Unauthorized') {
    return new AppError(401, 'UNAUTHORIZED', message)
  }
  static forbidden(message = 'Forbidden') {
    return new AppError(403, 'FORBIDDEN', message)
  }
  static notFound(message = 'Not found') {
    return new AppError(404, 'NOT_FOUND', message)
  }
  static conflict(message: string, details?: Record<string, unknown>) {
    return new AppError(409, 'CONFLICT', message, details)
  }
  static upstream(message: string) {
    return new AppError(502, 'UPSTREAM_ERROR', message)
  }
}

/** Builds the standard error response body for an AppError. */
export function appErrorBody(err: AppError): Record<string, unknown> {
  return {
    error: err.message,
    code: err.code,
    ...(err.details ? { details: err.details } : {}),
    ...(err.extras ?? {}),
  }
}

/** Convenience: returns a NextResponse for an AppError without throwing. */
export function appErrorResponse(err: AppError): NextResponse {
  return NextResponse.json(appErrorBody(err), { status: err.statusCode })
}

/** Maps any thrown value to a safe NextResponse. */
export function toErrorResponse(error: unknown): NextResponse {
  if (error instanceof AppError) {
    return appErrorResponse(error)
  }
  // Zod validation failures surface as 400s.
  if (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: string }).name === 'ZodError'
  ) {
    const issues = (error as { issues?: unknown }).issues
    return NextResponse.json(
      { error: 'Validation failed', code: 'VALIDATION_FAILED', details: { issues } },
      { status: 400 },
    )
  }
  logger.error({ err: error }, 'Unhandled route error')
  return NextResponse.json(
    { error: 'Internal server error', code: 'INTERNAL_ERROR' },
    { status: 500 },
  )
}

type RouteHandler<Args extends unknown[]> = (
  ...args: Args
) => Promise<NextResponse> | NextResponse

/**
 * Wraps a route handler so thrown AppErrors (and unexpected exceptions)
 * become consistent JSON error responses. Usage:
 *
 *   export const POST = withApiErrors(async (request: NextRequest) => { ... })
 */
export function withApiErrors<Args extends unknown[]>(
  handler: RouteHandler<Args>,
): RouteHandler<Args> {
  return async (...args: Args) => {
    try {
      return await handler(...args)
    } catch (error) {
      return toErrorResponse(error)
    }
  }
}
