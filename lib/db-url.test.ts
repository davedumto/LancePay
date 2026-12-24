import { describe, expect, it } from 'vitest'
import {
  buildDatabaseUrl,
  classifyConnectionMode,
  isNeonPooledHost,
  maskDatabaseHost,
} from './db-url'

describe('isNeonPooledHost', () => {
  it('recognizes a Neon pooled host', () => {
    expect(isNeonPooledHost('ep-abc-123-pooler.us-east-2.aws.neon.tech')).toBe(true)
  })

  it('does not match a direct (non-pooler) Neon host', () => {
    expect(isNeonPooledHost('ep-abc-123.us-east-2.aws.neon.tech')).toBe(false)
  })

  it('does not false-positive on "pooler" appearing mid-label', () => {
    expect(isNeonPooledHost('my-poolerish-host.example.com')).toBe(false)
  })
})

describe('buildDatabaseUrl', () => {
  it('returns undefined for a missing URL', () => {
    expect(buildDatabaseUrl(undefined)).toBeUndefined()
  })

  it('returns a non-postgres URL unchanged', () => {
    expect(buildDatabaseUrl('not a url')).toBe('not a url')
  })

  it('adds default connection params for a direct host', () => {
    const result = buildDatabaseUrl('postgresql://user:pass@ep-abc.neon.tech/db', {})!
    const url = new URL(result)
    expect(url.searchParams.get('connection_limit')).toBe('1')
    expect(url.searchParams.get('pool_timeout')).toBe('10')
    expect(url.searchParams.get('connect_timeout')).toBe('15')
    expect(url.searchParams.has('pgbouncer')).toBe(false)
  })

  it('adds pgbouncer=true for a pooled host', () => {
    const result = buildDatabaseUrl('postgresql://user:pass@ep-abc-pooler.neon.tech/db', {})!
    expect(new URL(result).searchParams.get('pgbouncer')).toBe('true')
  })

  it('respects params already present on the URL instead of overriding them', () => {
    const result = buildDatabaseUrl('postgresql://user:pass@ep-abc.neon.tech/db?connection_limit=5', {})!
    expect(new URL(result).searchParams.get('connection_limit')).toBe('5')
  })

  it('reads overrides from the provided env instead of process.env', () => {
    const result = buildDatabaseUrl('postgresql://user:pass@ep-abc.neon.tech/db', {
      DB_CONNECTION_LIMIT: '7',
    })!
    expect(new URL(result).searchParams.get('connection_limit')).toBe('7')
  })

  it('falls back to the default for an invalid override value', () => {
    const result = buildDatabaseUrl('postgresql://user:pass@ep-abc.neon.tech/db', {
      DB_CONNECTION_LIMIT: '5.5x',
    })!
    expect(new URL(result).searchParams.get('connection_limit')).toBe('1')
  })
})

describe('classifyConnectionMode', () => {
  it('classifies a pooled Neon URL', () => {
    expect(classifyConnectionMode('postgresql://u:p@ep-abc-pooler.neon.tech/db')).toBe('pooled')
  })

  it('classifies a direct Neon URL', () => {
    expect(classifyConnectionMode('postgresql://u:p@ep-abc.neon.tech/db')).toBe('direct')
  })

  it('returns unknown for a missing URL', () => {
    expect(classifyConnectionMode(undefined)).toBe('unknown')
  })

  it('returns unknown for an unparseable URL', () => {
    expect(classifyConnectionMode('not a url')).toBe('unknown')
  })
})

describe('maskDatabaseHost', () => {
  it('extracts only the hostname, dropping credentials and db name', () => {
    expect(maskDatabaseHost('postgresql://user:secretpass@ep-abc.neon.tech:5432/mydb?x=1')).toBe(
      'ep-abc.neon.tech'
    )
  })

  it('returns null for a missing URL', () => {
    expect(maskDatabaseHost(undefined)).toBeNull()
  })

  it('returns null for an unparseable URL', () => {
    expect(maskDatabaseHost('not a url')).toBeNull()
  })

  it('never includes the password in its output', () => {
    const masked = maskDatabaseHost('postgresql://user:secretpass@ep-abc.neon.tech/db')
    expect(masked).not.toContain('secretpass')
  })
})
