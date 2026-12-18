import { describe, it, expect, vi, afterEach } from 'vitest'
import { apiFetch, ApiError, parseApiErrorBody } from './api-fetch'

afterEach(() => vi.unstubAllGlobals())

function mockFetch(status: number, body: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      }),
    ),
  )
}

describe('parseApiErrorBody', () => {
  it('parses the canonical envelope', () => {
    expect(
      parseApiErrorBody({ error: { code: 'INVALID_CURSOR', message: 'Invalid cursor' } }),
    ).toEqual({ code: 'INVALID_CURSOR', message: 'Invalid cursor', details: undefined })
  })

  it('parses the legacy string error shape', () => {
    expect(parseApiErrorBody({ error: 'Unauthorized' })).toEqual({
      code: 'UNKNOWN',
      message: 'Unauthorized',
    })
  })

  it('parses the GraphQL errors shape including extensions.code', () => {
    expect(
      parseApiErrorBody({
        errors: [{ message: 'Forbidden', extensions: { code: 'FORBIDDEN' } }],
      }),
    ).toEqual({ code: 'FORBIDDEN', message: 'Forbidden' })
  })

  it('returns an empty body for unrecognized payloads', () => {
    expect(parseApiErrorBody(null)).toEqual({})
    expect(parseApiErrorBody('nope')).toEqual({})
  })
})

describe('apiFetch', () => {
  it('returns decoded JSON on success', async () => {
    mockFetch(200, { ok: true })
    await expect(apiFetch('/api/transactions')).resolves.toEqual({ ok: true })
  })

  it('throws ApiError with code and status on the envelope', async () => {
    mockFetch(400, { error: { code: 'INVALID_CURSOR', message: 'Invalid cursor' } })
    const err = await apiFetch('/api/transactions').catch((e) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err.status).toBe(400)
    expect(err.code).toBe('INVALID_CURSOR')
    expect(err.message).toBe('Invalid cursor')
  })

  it('still surfaces legacy string errors', async () => {
    mockFetch(401, { error: 'Unauthorized' })
    const err = await apiFetch('/api/transactions').catch((e) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err.message).toBe('Unauthorized')
  })
})
