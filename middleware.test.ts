import { NextRequest } from 'next/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/rate-limit', () => ({
  checkRequestRateLimit: vi.fn(() => null),
  rateLimitExceededBody: vi.fn(),
  rateLimitHeaders: vi.fn(() => ({})),
}))

import { middleware } from './middleware'
import { DEFAULT_API_VERSION, RESOLVED_API_VERSION_HEADER } from '@/lib/api-versions'

function apiRequest(headers: Record<string, string> = {}) {
  return new NextRequest('https://lancepay.test/api/invoices', { headers })
}

describe('middleware API version pinning', () => {
  it('resolves to the default stable version when the header is omitted', () => {
    const response = middleware(apiRequest())
    expect(response.headers.get(RESOLVED_API_VERSION_HEADER)).toBe(DEFAULT_API_VERSION)
    expect(response.headers.get('Deprecation')).toBeNull()
  })

  it('pins to an explicitly requested active version with no deprecation headers', () => {
    const response = middleware(apiRequest({ 'x-api-version': DEFAULT_API_VERSION }))
    expect(response.headers.get(RESOLVED_API_VERSION_HEADER)).toBe(DEFAULT_API_VERSION)
    expect(response.headers.get('Deprecation')).toBeNull()
  })

  it('adds Deprecation and Sunset headers for a deprecated version', () => {
    const response = middleware(apiRequest({ 'x-api-version': '2025-10-01' }))
    expect(response.headers.get(RESOLVED_API_VERSION_HEADER)).toBe('2025-10-01')
    expect(response.headers.get('Deprecation')).toBe('true')
    expect(response.headers.get('Sunset')).toBeTruthy()
  })

  it('adds Deprecation headers for a sunset version', () => {
    const response = middleware(apiRequest({ 'x-api-version': '2025-01-01' }))
    expect(response.headers.get('Deprecation')).toBe('true')
  })

  it('rejects an unknown version with 400 instead of defaulting', () => {
    const response = middleware(apiRequest({ 'x-api-version': '1999-01-01' }))
    expect(response.status).toBe(400)
  })
})
