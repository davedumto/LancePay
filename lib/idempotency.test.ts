import { describe, it, expect, vi, beforeEach } from 'vitest'

// In-memory fake of the IdempotencyRecord delegate so tests exercise both
// the durable and in-process layers of lib/idempotency.ts.
const records = new Map<string, any>()
const recordKey = (u: string, s: string, k: string) => `${u}:${s}:${k}`

vi.mock('@/lib/db', () => ({
  prisma: {
    idempotencyRecord: {
      findUnique: vi.fn(async ({ where }: any) => {
        const c = where.userId_scope_key
        return records.get(recordKey(c.userId, c.scope, c.key)) ?? null
      }),
      create: vi.fn(async ({ data }: any) => {
        const k = recordKey(data.userId, data.scope, data.key)
        if (records.has(k)) {
          const err: any = new Error('Unique constraint failed')
          err.code = 'P2002'
          throw err
        }
        const row = { id: `rec-${records.size}`, ...data }
        records.set(k, row)
        return row
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const c = where.userId_scope_key
        const k = recordKey(c.userId, c.scope, c.key)
        const row = records.get(k)
        if (!row) throw new Error('not found')
        Object.assign(row, data)
        return row
      }),
      delete: vi.fn(async ({ where }: any) => {
        const c = where.userId_scope_key
        records.delete(recordKey(c.userId, c.scope, c.key))
      }),
    },
  },
}))

import {
  claimIdempotency,
  completeIdempotency,
  releaseIdempotency,
  hashIdempotencyBody,
  __clearIdempotencyCache,
} from './idempotency'

const base = {
  userId: 'user-1',
  scope: 'POST /api/test',
  key: 'key-1',
  requestHash: hashIdempotencyBody({ a: 1 }),
}

beforeEach(() => {
  records.clear()
  __clearIdempotencyCache()
})

describe('claimIdempotency', () => {
  it('executes on first claim and replays the stored response on repeat', async () => {
    expect((await claimIdempotency(base)).kind).toBe('execute')
    await completeIdempotency(base, { status: 201, body: { ok: true } })

    const replay = await claimIdempotency(base)
    expect(replay).toEqual({ kind: 'replay', status: 201, body: { ok: true } })
  })

  it('rejects a concurrent duplicate while the first is in progress', async () => {
    expect((await claimIdempotency(base)).kind).toBe('execute')
    expect((await claimIdempotency(base)).kind).toBe('in-progress')
  })

  it('returns 409 mismatch when the key is reused with a different body', async () => {
    expect((await claimIdempotency(base)).kind).toBe('execute')
    await completeIdempotency(base, { status: 200, body: {} })

    const mismatch = await claimIdempotency({
      ...base,
      requestHash: hashIdempotencyBody({ a: 2 }),
    })
    expect(mismatch.kind).toBe('mismatch')
  })

  it('scopes keys per user and per route', async () => {
    await claimIdempotency(base)
    await completeIdempotency(base, { status: 200, body: { n: 1 } })

    const otherUser = await claimIdempotency({ ...base, userId: 'user-2' })
    const otherScope = await claimIdempotency({ ...base, scope: 'POST /api/other' })
    expect(otherUser.kind).toBe('execute')
    expect(otherScope.kind).toBe('execute')
  })

  it('releaseIdempotency frees the key for a genuine retry', async () => {
    await claimIdempotency(base)
    await releaseIdempotency(base)
    expect((await claimIdempotency(base)).kind).toBe('execute')
  })

  it('survives a process restart via the durable record', async () => {
    await claimIdempotency(base)
    await completeIdempotency(base, { status: 200, body: { persisted: true } })
    __clearIdempotencyCache() // simulate restart: memory gone, DB remains
    const replay = await claimIdempotency(base)
    expect(replay).toEqual({ kind: 'replay', status: 200, body: { persisted: true } })
  })
})
