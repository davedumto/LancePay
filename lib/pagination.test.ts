import { describe, it, expect } from 'vitest'
import {
  encodeCursor,
  decodeCursor,
  parsePagination,
  cursorWhere,
  buildNextCursor,
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
} from './pagination'

const item = (id: string, createdAt: string) => ({ id, createdAt: new Date(createdAt) })

describe('encodeCursor / decodeCursor', () => {
  it('round-trips a cursor position', () => {
    const cursor = encodeCursor(item('tx_1', '2026-01-02T03:04:05.000Z'))
    const decoded = decodeCursor(cursor)
    expect(decoded).not.toBeNull()
    expect(decoded!.id).toBe('tx_1')
    expect(decoded!.createdAt.toISOString()).toBe('2026-01-02T03:04:05.000Z')
  })

  it('accepts string createdAt values', () => {
    const cursor = encodeCursor({ id: 'a', createdAt: '2026-01-01T00:00:00Z' })
    expect(decodeCursor(cursor)?.id).toBe('a')
  })

  it.each([
    ['not-base64-json', '!!!'],
    ['empty string', ''],
    ['json array', Buffer.from('[]').toString('base64url')],
    ['missing id', Buffer.from(JSON.stringify({ createdAt: '2026-01-01T00:00:00Z' })).toString('base64url')],
    ['bad date', Buffer.from(JSON.stringify({ createdAt: 'not-a-date', id: 'x' })).toString('base64url')],
    ['tampered payload', Buffer.from(JSON.stringify({ createdAt: '2026-01-01T00:00:00Z', id: 'x', admin: true })).toString('base64url') + 'AAAA'],
  ])('rejects %s', (_label, raw) => {
    // Note: the "tampered payload" case above appends garbage which breaks
    // base64url decoding of the JSON; pure re-encodes of valid shapes are
    // covered by the rejection cases above.
    if (raw === '') {
      // empty cursor is treated as "no cursor" by parsePagination, not decodeCursor
      expect(decodeCursor(raw)).toBeNull()
      return
    }
    expect(decodeCursor(raw)).toBeNull()
  })
})

describe('parsePagination', () => {
  it('defaults to DEFAULT_PAGE_SIZE with no params', () => {
    const result = parsePagination(new URLSearchParams())
    expect(result).toEqual({ ok: true, params: { limit: DEFAULT_PAGE_SIZE, cursor: null } })
  })

  it('parses a valid limit and cursor', () => {
    const cursor = encodeCursor(item('t1', '2026-01-01T00:00:00Z'))
    const params = new URLSearchParams({ limit: '10', cursor })
    const result = parsePagination(params)
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.params.limit).toBe(10)
      expect(result.params.cursor?.id).toBe('t1')
    }
  })

  it.each(['0', '-1', 'abc', String(MAX_PAGE_SIZE + 1), '1.5'])(
    'rejects invalid limit %s',
    (limit) => {
      expect(parsePagination(new URLSearchParams({ limit }))).toEqual({
        ok: false,
        reason: 'invalid_limit',
      })
    },
  )

  it('accepts the maximum page size', () => {
    const result = parsePagination(new URLSearchParams({ limit: String(MAX_PAGE_SIZE) }))
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.params.limit).toBe(MAX_PAGE_SIZE)
  })

  it('rejects a tampered cursor with invalid_cursor', () => {
    const result = parsePagination(new URLSearchParams({ cursor: 'bm90LWEtY3Vyc29y' }))
    expect(result).toEqual({ ok: false, reason: 'invalid_cursor' })
  })

  it('treats an empty cursor param as absent', () => {
    const result = parsePagination(new URLSearchParams({ cursor: '' }))
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.params.cursor).toBeNull()
  })
})

describe('cursorWhere', () => {
  it('builds a stable (createdAt, id) position filter', () => {
    const where = cursorWhere({ createdAt: new Date('2026-01-01T00:00:00Z'), id: 't9' })
    expect(where.OR).toHaveLength(2)
    expect(where.OR[0]).toEqual({ createdAt: { lt: new Date('2026-01-01T00:00:00Z') } })
    expect(where.OR[1]).toEqual({
      createdAt: new Date('2026-01-01T00:00:00Z'),
      id: { lt: 't9' },
    })
  })
})

describe('buildNextCursor', () => {
  it('returns a cursor when more rows exist', () => {
    const cursor = buildNextCursor(item('t2', '2026-01-01T00:00:00Z'), true)
    expect(cursor).not.toBeNull()
    expect(decodeCursor(cursor!)?.id).toBe('t2')
  })

  it('returns null on the last page', () => {
    expect(buildNextCursor(item('t2', '2026-01-01T00:00:00Z'), false)).toBeNull()
    expect(buildNextCursor(undefined, true)).toBeNull()
  })
})
