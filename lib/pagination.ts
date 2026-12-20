// Shared cursor pagination for list endpoints.
//
// Cursors are opaque base64url-encoded JSON payloads of the form
// { "createdAt": "<iso>", "id": "<id>" } referencing the last row of the
// previous page. Ordering is always stable: createdAt DESC, id DESC, so a
// cursor unambiguously identifies a position even when several rows share a
// timestamp. Clients must treat the cursor as opaque and must not parse or
// construct it themselves.

export const DEFAULT_PAGE_SIZE = 20
export const MAX_PAGE_SIZE = 100

export interface CursorPosition {
  createdAt: Date
  id: string
}

export interface PaginationParams {
  limit: number
  cursor: CursorPosition | null
}

export type ParsePaginationResult =
  | { ok: true; params: PaginationParams }
  | { ok: false; reason: 'invalid_limit' | 'invalid_cursor' }

interface CursorPayload {
  createdAt: string
  id: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function encodeCursor(position: { createdAt: Date | string; id: string }): string {
  const payload: CursorPayload = {
    createdAt:
      position.createdAt instanceof Date
        ? position.createdAt.toISOString()
        : new Date(position.createdAt).toISOString(),
    id: position.id,
  }
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
}

/**
 * Decodes a cursor produced by encodeCursor. Returns null for anything that
 * is not a well-formed cursor payload (tampered, truncated, wrong shape).
 */
export function decodeCursor(raw: string): CursorPosition | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'))
  } catch {
    return null
  }
  if (!isRecord(parsed)) return null
  const { createdAt, id } = parsed as Partial<CursorPayload>
  if (typeof createdAt !== 'string' || typeof id !== 'string' || id.length === 0) {
    return null
  }
  const date = new Date(createdAt)
  if (Number.isNaN(date.getTime())) return null
  return { createdAt: date, id }
}

function parseLimit(raw: string | null): number | null {
  if (raw === null) return DEFAULT_PAGE_SIZE
  if (!/^\d+$/.test(raw)) return null
  const limit = Number.parseInt(raw, 10)
  if (limit < 1 || limit > MAX_PAGE_SIZE) return null
  return limit
}

/**
 * Parses `limit` and `cursor` query parameters. `limit` defaults to
 * DEFAULT_PAGE_SIZE and is capped at MAX_PAGE_SIZE; `cursor` must have been
 * produced by encodeCursor. Callers should map `ok: false` to a 400 response
 * with a stable error code (INVALID_LIMIT / INVALID_CURSOR).
 */
export function parsePagination(
  searchParams: URLSearchParams | Record<string, string | string[] | undefined>,
): ParsePaginationResult {
  const get = (key: string): string | null => {
    if (searchParams instanceof URLSearchParams) {
      return searchParams.get(key)
    }
    const value = searchParams[key]
    return typeof value === 'string' ? value : null
  }

  const limit = parseLimit(get('limit'))
  if (limit === null) return { ok: false, reason: 'invalid_limit' }

  const rawCursor = get('cursor')
  let cursor: CursorPosition | null = null
  if (rawCursor !== null && rawCursor !== '') {
    cursor = decodeCursor(rawCursor)
    if (!cursor) return { ok: false, reason: 'invalid_cursor' }
  }

  return { ok: true, params: { limit, cursor } }
}

/**
 * Stable ordering shared by every cursor-paginated list: newest first, with
 * `id` as the tie-breaker so pages never overlap or skip rows.
 */
export const CURSOR_ORDER_BY = [
  { createdAt: 'desc' },
  { id: 'desc' },
] as const

/**
 * Prisma `where` fragment that selects rows strictly after `cursor` in
 * CURSOR_ORDER_BY order. Merge into the route's existing where clause:
 *   where: { userId, ...(cursor ? { AND: cursorWhere(cursor) } : {}) }
 * or simply spread the OR into an AND array.
 */
export function cursorWhere(cursor: CursorPosition) {
  return {
    OR: [
      { createdAt: { lt: cursor.createdAt } },
      { createdAt: cursor.createdAt, id: { lt: cursor.id } },
    ],
  }
}

/**
 * Builds the `nextCursor` for a response. Fetch `limit + 1` rows, pass the
 * rows that were actually returned (already sliced to `limit`) plus whether
 * an extra row exists; returns null on the last page.
 */
export function buildNextCursor(
  lastItem: { createdAt: Date | string; id: string } | undefined,
  hasMore: boolean,
): string | null {
  if (!hasMore || !lastItem) return null
  return encodeCursor(lastItem)
}
