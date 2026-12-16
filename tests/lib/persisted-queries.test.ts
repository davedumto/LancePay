import { describe, it, expect, beforeEach, vi } from 'vitest'

// In-memory stand-in for the PersistedQuery table, shared with the mock.
const dbStore = vi.hoisted(() => {
  const rows = new Map<string, any>()
  const key = (appId: string, hash: string) => `${appId}:${hash}`
  return {
    rows,
    key,
    findUnique: vi.fn(async ({ where }: any) => {
      const { appId, hash } = where.appId_hash
      return rows.get(key(appId, hash)) ?? null
    }),
    upsert: vi.fn(async ({ where, create, update }: any) => {
      const { appId, hash } = where.appId_hash
      const k = key(appId, hash)
      const existing = rows.get(k)
      const now = new Date()
      const row = existing
        ? { ...existing, ...update, updatedAt: now }
        : {
            id: `pq_${rows.size + 1}`,
            ...create,
            createdAt: now,
            updatedAt: now,
          }
      rows.set(k, row)
      return row
    }),
  }
})

vi.mock('@/lib/db', () => ({
  prisma: {
    persistedQuery: {
      findUnique: dbStore.findUnique,
      upsert: dbStore.upsert,
    },
  },
}))

import {
  getPersistedQuery,
  registerPersistedQuery,
  invalidatePersistedQuery,
  resetPersistedQueryStore,
} from '@/lib/persisted-queries'

describe('persisted queries store (#1884)', () => {
  beforeEach(() => {
    dbStore.rows.clear()
    vi.clearAllMocks()
    resetPersistedQueryStore()
  })

  it('registers a query and resolves it by appId + hash', async () => {
    const record = await registerPersistedQuery(
      'app_1',
      'hash_a',
      'query { user { id } }',
      { normalized: 'query { user { id } }', depth: 2, complexity: 3 },
    )

    expect(record.query).toBe('query { user { id } }')
    expect(record.depth).toBe(2)

    // Registration populated the read-through cache — served without a DB read
    const cached = await getPersistedQuery('app_1', 'hash_a')
    expect(cached?.query).toBe('query { user { id } }')
    expect(dbStore.findUnique).toHaveBeenCalledTimes(0)

    // After a cold start the same lookup falls through to Postgres once,
    // then is cached again
    resetPersistedQueryStore()
    const found = await getPersistedQuery('app_1', 'hash_a')
    expect(found?.query).toBe('query { user { id } }')
    expect(dbStore.findUnique).toHaveBeenCalledTimes(1)

    await getPersistedQuery('app_1', 'hash_a')
    expect(dbStore.findUnique).toHaveBeenCalledTimes(1)
  })

  it('scopes lookups by appId — same hash under another app is not found', async () => {
    await registerPersistedQuery('app_1', 'hash_shared', 'query A')
    expect(await getPersistedQuery('app_2', 'hash_shared')).toBeUndefined()
    expect(await getPersistedQuery('app_1', 'hash_shared')).toBeDefined()
  })

  it('survives a simulated cold start — cache cleared, DB row still resolves', async () => {
    await registerPersistedQuery('app_1', 'hash_cold', 'query { cold }')

    // Simulate instance recycle: in-process cache gone, Postgres intact
    resetPersistedQueryStore()
    // register() wrote via upsert only — no reads yet
    expect(dbStore.findUnique).toHaveBeenCalledTimes(0)

    const found = await getPersistedQuery('app_1', 'hash_cold')
    expect(found?.query).toBe('query { cold }')
    expect(dbStore.findUnique).toHaveBeenCalledWith({
      where: { appId_hash: { appId: 'app_1', hash: 'hash_cold' } },
    })
  })

  it('invalidatePersistedQuery forces a fresh DB read', async () => {
    await registerPersistedQuery('app_1', 'hash_inv', 'query V1')
    await getPersistedQuery('app_1', 'hash_inv') // populate cache

    invalidatePersistedQuery('app_1', 'hash_inv')
    // Simulate an out-of-band update to the stored row
    dbStore.rows.get(dbStore.key('app_1', 'hash_inv')).query = 'query V2'

    const found = await getPersistedQuery('app_1', 'hash_inv')
    expect(found?.query).toBe('query V2')
  })

  it('returns undefined for unknown hashes without caching the miss', async () => {
    expect(await getPersistedQuery('app_1', 'nope')).toBeUndefined()
    expect(await getPersistedQuery('app_1', 'nope')).toBeUndefined()
    // Misses are not cached — every lookup hits the DB
    expect(dbStore.findUnique).toHaveBeenCalledTimes(2)
  })

  it('registerPersistedQuery upserts — re-registering refreshes the row', async () => {
    await registerPersistedQuery('app_1', 'hash_up', 'query old')
    const updated = await registerPersistedQuery('app_1', 'hash_up', 'query new')

    expect(updated.query).toBe('query new')
    const found = await getPersistedQuery('app_1', 'hash_up')
    expect(found?.query).toBe('query new')
    expect(dbStore.rows.size).toBe(1)
  })
})
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  computePersistedQueryHash,
  getPersistedQuery,
  normalizePersistedQuery,
  PersistedQueryConflictError,
  PersistedQueryHashMismatchError,
  pruneStalePersistedQueries,
  PERSISTED_QUERY_STORE,
  registerPersistedQuery,
  resetPersistedQueryStore,
} from '@/lib/persisted-queries'

const QUERY = 'query GetUser {\n  # fetch user\n  user { id name }\n}'

describe('persisted query hashing (#1885)', () => {
  beforeEach(() => {
    resetPersistedQueryStore()
  })

  it('normalizes comments and whitespace before hashing', () => {
    expect(normalizePersistedQuery(QUERY)).toBe('query GetUser { user { id name } }')
    // Formatting differences that normalize away produce the same hash
    const reformatted = 'query   GetUser { user { id name } }'
    expect(computePersistedQueryHash(reformatted)).toBe(
      computePersistedQueryHash(QUERY),
    )
  })

  it('registers successfully when the hash matches the normalized query', () => {
    const hash = computePersistedQueryHash(QUERY)
    const record = registerPersistedQuery('app_1', hash, QUERY)
    expect(record.hash).toBe(hash)
    expect(record.query).toBe(QUERY)
    expect(getPersistedQuery('app_1', hash)?.query).toBe(QUERY)
  })

  it('rejects a hash that is not the SHA-256 of the query text', () => {
    expect(() =>
      registerPersistedQuery('app_1', 'deadbeef'.repeat(8), QUERY),
    ).toThrow(PersistedQueryHashMismatchError)
    try {
      registerPersistedQuery('app_1', 'bad', QUERY)
    } catch (error) {
      expect((error as PersistedQueryHashMismatchError).code).toBe('HASH_MISMATCH')
      expect((error as PersistedQueryHashMismatchError).computedHash).toBe(
        computePersistedQueryHash(QUERY),
      )
    }
  })

  it('rejects re-registration of the same hash with different query text', () => {
    const hash = computePersistedQueryHash(QUERY)
    registerPersistedQuery('app_1', hash, QUERY)

    // Identical raw text is idempotent
    const again = registerPersistedQuery('app_1', hash, QUERY)
    expect(again.query).toBe(QUERY)

    // Different raw text that normalizes to the same query shares the
    // hash but conflicts on the stored text
    const sameNormalized = 'query GetUser { user { id name } }'
    expect(computePersistedQueryHash(sameNormalized)).toBe(hash)
    expect(() => registerPersistedQuery('app_1', hash, sameNormalized)).toThrow(
      PersistedQueryConflictError,
    )
  })
})

describe('persisted query access metrics (#1886)', () => {
  beforeEach(() => {
    resetPersistedQueryStore()
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('increments accessCount and refreshes lastAccessedAt on every lookup', () => {
    const hash = computePersistedQueryHash(QUERY)
    registerPersistedQuery('app_1', hash, QUERY)

    vi.advanceTimersByTime(1000)
    getPersistedQuery('app_1', hash)
    vi.advanceTimersByTime(1000)
    const record = getPersistedQuery('app_1', hash)

    expect(record?.accessCount).toBe(2)
    expect(record?.lastAccessedAt.getTime()).toBe(Date.now())
  })

  it('does not count lookups for missing or wrong-app hashes', () => {
    const hash = computePersistedQueryHash(QUERY)
    registerPersistedQuery('app_1', hash, QUERY)

    expect(getPersistedQuery('app_2', hash)).toBeUndefined()
    expect(getPersistedQuery('app_1', 'unknown')).toBeUndefined()
    expect(getPersistedQuery('app_1', hash)?.accessCount).toBe(1)
  })

  it('prunes records not accessed within the configured window', () => {
    const hashA = computePersistedQueryHash('query A { a }')
    const hashB = computePersistedQueryHash('query B { b }')
    registerPersistedQuery('app_1', hashA, 'query A { a }')
    registerPersistedQuery('app_1', hashB, 'query B { b }')

    // Touch B so it stays fresh; let A go stale
    vi.advanceTimersByTime(40 * 24 * 60 * 60 * 1000) // 40 days
    getPersistedQuery('app_1', hashB)

    const pruned = pruneStalePersistedQueries(30 * 24 * 60 * 60 * 1000)
    expect(pruned).toBe(1)
    expect(getPersistedQueryRaw('app_1', hashA)).toBeUndefined()
    expect(getPersistedQuery('app_1', hashB)).toBeDefined()
  })
})

// Access-count-free peek for asserting store contents without mutating metrics.
function getPersistedQueryRaw(appId: string, hash: string) {
  return PERSISTED_QUERY_STORE.get(`${appId}:${hash}`)
}
