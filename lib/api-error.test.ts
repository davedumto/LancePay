import { describe, it, expect } from 'vitest'
import { apiError, API_ERROR_CODES } from './api-error'

describe('apiError', () => {
  it('returns the canonical envelope on success path construction', async () => {
    const res = apiError(400, API_ERROR_CODES.BAD_REQUEST, 'Invalid amount')
    expect(res.status).toBe(400)
    const json = await res.json()
    expect(json).toEqual({
      error: { code: 'BAD_REQUEST', message: 'Invalid amount' },
    })
  })

  it('includes optional details when provided', async () => {
    const res = apiError(403, 'SANCTIONS_BLOCKED', 'Blocked', { status: 'flagged' })
    const json = await res.json()
    expect(json.error.details).toEqual({ status: 'flagged' })
  })

  it('omits details when undefined', async () => {
    const res = apiError(404, API_ERROR_CODES.NOT_FOUND, 'User not found', undefined)
    const json = await res.json()
    expect(json.error).not.toHaveProperty('details')
  })
})
