import { describe, expect, it } from 'vitest'
import {
  API_VERSIONS,
  DEFAULT_API_VERSION,
  deprecationHeadersFor,
  resolveApiVersion,
} from './api-versions'

describe('resolveApiVersion', () => {
  it('defaults to the stable version when the header is omitted', () => {
    const resolution = resolveApiVersion(null)
    expect(resolution.ok).toBe(true)
    if (resolution.ok) {
      expect(resolution.result.version).toBe(DEFAULT_API_VERSION)
      expect(resolution.result.info.status).toBe('active')
    }
  })

  it('defaults to the stable version when the header is an empty string', () => {
    const resolution = resolveApiVersion('   ')
    expect(resolution.ok).toBe(true)
    if (resolution.ok) expect(resolution.result.version).toBe(DEFAULT_API_VERSION)
  })

  it('pins to an explicitly requested active version', () => {
    const resolution = resolveApiVersion(DEFAULT_API_VERSION)
    expect(resolution.ok).toBe(true)
    if (resolution.ok) expect(resolution.result.version).toBe(DEFAULT_API_VERSION)
  })

  it('pins to a deprecated version instead of silently upgrading it', () => {
    const resolution = resolveApiVersion('2025-10-01')
    expect(resolution.ok).toBe(true)
    if (resolution.ok) {
      expect(resolution.result.version).toBe('2025-10-01')
      expect(resolution.result.info.status).toBe('deprecated')
    }
  })

  it('pins to a sunset version', () => {
    const resolution = resolveApiVersion('2025-01-01')
    expect(resolution.ok).toBe(true)
    if (resolution.ok) expect(resolution.result.info.status).toBe('sunset')
  })

  it('rejects an unknown version rather than falling back to default', () => {
    const resolution = resolveApiVersion('1999-01-01')
    expect(resolution.ok).toBe(false)
    if (!resolution.ok) expect(resolution.error).toMatch(/unknown api version/i)
  })

  it('trims surrounding whitespace before matching', () => {
    const resolution = resolveApiVersion(`  ${DEFAULT_API_VERSION}  `)
    expect(resolution.ok).toBe(true)
    if (resolution.ok) expect(resolution.result.version).toBe(DEFAULT_API_VERSION)
  })
})

describe('deprecationHeadersFor', () => {
  it('adds no headers for an active version', () => {
    const active = API_VERSIONS.find((v) => v.status === 'active')!
    expect(deprecationHeadersFor(active)).toEqual({})
  })

  it('adds Deprecation and Sunset headers for a deprecated version', () => {
    const deprecated = API_VERSIONS.find((v) => v.status === 'deprecated')!
    const headers = deprecationHeadersFor(deprecated)
    expect(headers.Deprecation).toBe('true')
    expect(headers.Sunset).toBe(new Date(deprecated.sunsetDate!).toUTCString())
    expect(headers.Link).toContain(deprecated.changelogUrl)
  })

  it('adds Deprecation headers for a sunset version', () => {
    const sunset = API_VERSIONS.find((v) => v.status === 'sunset')!
    const headers = deprecationHeadersFor(sunset)
    expect(headers.Deprecation).toBe('true')
  })

  it('omits Sunset when a version has no sunsetDate', () => {
    const noSunset = { ...API_VERSIONS[0], status: 'deprecated' as const, sunsetDate: null }
    const headers = deprecationHeadersFor(noSunset)
    expect(headers.Deprecation).toBe('true')
    expect(headers.Sunset).toBeUndefined()
  })
})
