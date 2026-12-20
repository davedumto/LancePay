import { describe, it, expect, vi } from 'vitest'
import { z } from 'zod'
import {
  AppError,
  appErrorBody,
  appErrorResponse,
  toErrorResponse,
  withApiErrors,
} from './app-error'

vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}))

describe('AppError', () => {
  it('carries status, code, message and details', () => {
    const err = new AppError(409, 'CONFLICT', 'Already exists', { id: 'x' })
    expect(err.statusCode).toBe(409)
    expect(err.code).toBe('CONFLICT')
    expect(err.message).toBe('Already exists')
    expect(err.details).toEqual({ id: 'x' })
    expect(err).toBeInstanceOf(Error)
  })

  it('factory helpers produce the right status codes', () => {
    expect(AppError.badRequest('bad').statusCode).toBe(400)
    expect(AppError.unauthorized().statusCode).toBe(401)
    expect(AppError.forbidden().statusCode).toBe(403)
    expect(AppError.notFound().statusCode).toBe(404)
    expect(AppError.conflict('dup').statusCode).toBe(409)
    expect(AppError.upstream('down').statusCode).toBe(502)
  })

  it('supports custom domain codes', () => {
    const err = new AppError(403, 'SANCTIONS_BLOCKED', 'blocked')
    expect(err.code).toBe('SANCTIONS_BLOCKED')
  })
})

describe('appErrorBody / appErrorResponse', () => {
  it('produces { error, code, details? } shape', () => {
    expect(appErrorBody(new AppError(400, 'BAD_REQUEST', 'nope'))).toEqual({
      error: 'nope',
      code: 'BAD_REQUEST',
    })
    expect(
      appErrorBody(new AppError(400, 'BAD_REQUEST', 'nope', { field: 'x' })),
    ).toEqual({ error: 'nope', code: 'BAD_REQUEST', details: { field: 'x' } })
  })

  it('merges extras at the top level', () => {
    const err = new AppError(400, 'GATEWAY_DEPTH_EXCEEDED', 'too deep', undefined, {
      depth: 9,
      tier: 'free',
    })
    const body = appErrorBody(err)
    expect(body.depth).toBe(9)
    expect(body.tier).toBe('free')
    expect(body.code).toBe('GATEWAY_DEPTH_EXCEEDED')
  })

  it('appErrorResponse sets the status code', async () => {
    const res = appErrorResponse(AppError.notFound('gone'))
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'gone', code: 'NOT_FOUND' })
  })
})

describe('toErrorResponse', () => {
  it('maps AppError to its status and body', async () => {
    const res = toErrorResponse(AppError.conflict('dup'))
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ error: 'dup', code: 'CONFLICT' })
  })

  it('maps ZodError to 400 VALIDATION_FAILED', async () => {
    const schema = z.object({ name: z.string() })
    const result = schema.safeParse({})
    if (result.success) throw new Error('expected failure')
    const res = toErrorResponse(result.error)
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.code).toBe('VALIDATION_FAILED')
    expect(body.details.issues).toBeDefined()
  })

  it('maps unknown errors to a generic 500 without leaking internals', async () => {
    const res = toErrorResponse(new Error('db password is hunter2'))
    expect(res.status).toBe(500)
    const body = await res.json()
    expect(body).toEqual({ error: 'Internal server error', code: 'INTERNAL_ERROR' })
    expect(JSON.stringify(body)).not.toContain('hunter2')
  })
})

describe('withApiErrors', () => {
  it('passes through successful responses', async () => {
    const handler = withApiErrors(async () => new Response('ok', { status: 200 }) as any)
    const res = await handler()
    expect(res.status).toBe(200)
  })

  it('converts thrown AppError into a response', async () => {
    const handler = withApiErrors(async () => {
      throw AppError.badRequest('bad input')
    })
    const res = await handler()
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'bad input', code: 'BAD_REQUEST' })
  })

  it('converts unexpected throws into a 500', async () => {
    const handler = withApiErrors(async () => {
      throw new Error('boom')
    })
    const res = await handler()
    expect(res.status).toBe(500)
  })
})
