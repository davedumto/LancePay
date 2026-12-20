import { createHash } from 'crypto'
import { prisma } from '@/lib/db'
import { logger } from '@/lib/logger'

// Shared idempotency helper for money-moving POST handlers.
//
// Semantics (Stripe-style):
//   - First request with a key claims it (`processing`) and executes.
//   - A repeat with the SAME request body hash replays the stored response.
//   - A repeat with a DIFFERENT body hash is rejected with 409
//     (`IdempotencyKeyMismatchError`).
//   - A concurrent duplicate while the first is still running gets 409
//     (`IdempotencyInProgressError`).
//   - If execution fails, the claim is released so a genuine retry can run.
//
// Storage: an `IdempotencyRecord` row per (userId, scope, key) when the
// Prisma model is available, plus an in-process memory layer that collapses
// concurrent double-submits on the same instance and keeps working in tests
// that mock prisma without the model.

export class IdempotencyInProgressError extends Error {
  readonly statusCode = 409
  readonly code = 'IDEMPOTENCY_IN_PROGRESS'
  constructor(scope: string) {
    super(`A request with this idempotency key is already in progress (${scope})`)
    this.name = 'IdempotencyInProgressError'
  }
}

export class IdempotencyKeyMismatchError extends Error {
  readonly statusCode = 409
  readonly code = 'IDEMPOTENCY_KEY_MISMATCH'
  constructor(scope: string) {
    super(`Idempotency key was already used with a different request body (${scope})`)
    this.name = 'IdempotencyKeyMismatchError'
  }
}

export interface IdempotencyClaim {
  userId: string
  /** Route/handler identifier, e.g. 'POST /api/payout-batches'. */
  scope: string
  /** Client-supplied key (body field or Idempotency-Key header). */
  key: string
  /** Hash of the canonical request payload; mismatches -> 409. */
  requestHash: string
}

export type IdempotencyClaimResult =
  | { kind: 'execute' }
  | { kind: 'replay'; status: number; body: unknown }
  | { kind: 'mismatch' }
  | { kind: 'in-progress' }

interface MemoryEntry {
  status: 'processing' | 'completed'
  requestHash: string
  responseStatus?: number
  responseBody?: unknown
}

const memoryStore = new Map<string, MemoryEntry>()

function memoryKey(c: Pick<IdempotencyClaim, 'userId' | 'scope' | 'key'>) {
  return `${c.userId}:${c.scope}:${c.key}`
}

/** Stable hash of a request payload for mismatch detection. */
export function hashIdempotencyBody(body: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(body ?? null))
    .digest('hex')
}

function prismaRecordClient(): any {
  // Tolerate test mocks that lack the model.
  return (prisma as any).idempotencyRecord ?? null
}

async function findRecord(c: IdempotencyClaim) {
  const client = prismaRecordClient()
  if (!client?.findUnique) return null
  try {
    return await client.findUnique({
      where: { userId_scope_key: { userId: c.userId, scope: c.scope, key: c.key } },
    })
  } catch {
    return null
  }
}

/**
 * Claims an idempotency key. Returns 'execute' when the caller should run the
 * handler, 'replay' with the stored response for exact repeats, 'mismatch'
 * when the key was used with a different body, and 'in-progress' for
 * concurrent duplicates.
 */
export async function claimIdempotency(
  claim: IdempotencyClaim,
): Promise<IdempotencyClaimResult> {
  const mk = memoryKey(claim)

  // 1. In-process layer: fast path for same-instance repeats/concurrency.
  const mem = memoryStore.get(mk)
  if (mem) {
    if (mem.status === 'processing') return { kind: 'in-progress' }
    if (mem.requestHash !== claim.requestHash) return { kind: 'mismatch' }
    return { kind: 'replay', status: mem.responseStatus ?? 200, body: mem.responseBody }
  }

  // 2. Durable layer.
  const record = await findRecord(claim)
  if (record) {
    if (record.status === 'processing') return { kind: 'in-progress' }
    if (record.requestHash !== claim.requestHash) return { kind: 'mismatch' }
    memoryStore.set(mk, {
      status: 'completed',
      requestHash: record.requestHash,
      responseStatus: record.responseStatus ?? 200,
      responseBody: record.responseBody,
    })
    return { kind: 'replay', status: record.responseStatus ?? 200, body: record.responseBody }
  }

  // 3. Claim: memory first (synchronous — no await between check and set),
  //    then the durable insert. A unique-violation means a peer instance won
  //    the race; re-read and treat as in-progress/replay.
  memoryStore.set(mk, { status: 'processing', requestHash: claim.requestHash })

  const client = prismaRecordClient()
  if (client?.create) {
    try {
      await client.create({
        data: {
          userId: claim.userId,
          scope: claim.scope,
          key: claim.key,
          requestHash: claim.requestHash,
          status: 'processing',
        },
      })
    } catch (err: any) {
      memoryStore.delete(mk)
      if (err?.code === 'P2002' || /unique/i.test(String(err?.message))) {
        const winner = await findRecord(claim)
        if (winner?.status === 'completed' && winner.requestHash === claim.requestHash) {
          return {
            kind: 'replay',
            status: winner.responseStatus ?? 200,
            body: winner.responseBody,
          }
        }
        return winner && winner.requestHash !== claim.requestHash
          ? { kind: 'mismatch' }
          : { kind: 'in-progress' }
      }
      // Non-unique DB failure: keep the memory claim and proceed — the
      // in-process layer still dedups this instance.
      logger.warn({ err }, 'idempotency: durable claim failed, continuing with memory claim')
      memoryStore.set(mk, { status: 'processing', requestHash: claim.requestHash })
    }
  }

  return { kind: 'execute' }
}

/** Stores the completed response for future replays. */
export async function completeIdempotency(
  claim: IdempotencyClaim,
  response: { status: number; body: unknown },
): Promise<void> {
  const mk = memoryKey(claim)
  memoryStore.set(mk, {
    status: 'completed',
    requestHash: claim.requestHash,
    responseStatus: response.status,
    responseBody: response.body,
  })

  const client = prismaRecordClient()
  if (!client?.update) return
  try {
    await client.update({
      where: { userId_scope_key: { userId: claim.userId, scope: claim.scope, key: claim.key } },
      data: { status: 'completed', responseStatus: response.status, responseBody: response.body as any },
    })
  } catch (err) {
    logger.warn({ err }, 'idempotency: failed to persist completed response')
  }
}

/** Releases a claim after a failed execution so a real retry can proceed. */
export async function releaseIdempotency(claim: IdempotencyClaim): Promise<void> {
  const mk = memoryKey(claim)
  memoryStore.delete(mk)
  const client = prismaRecordClient()
  if (!client?.delete) return
  try {
    await client.delete({
      where: { userId_scope_key: { userId: claim.userId, scope: claim.scope, key: claim.key } },
    })
  } catch {
    // Best effort — an orphaned 'processing' row expires with the record TTL.
  }
}

/** Test hook: clears the in-process layer. */
export function __clearIdempotencyCache(): void {
  memoryStore.clear()
}
