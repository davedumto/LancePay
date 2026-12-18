import { describe, it, expect, vi } from 'vitest'
import { withHorizonReadRetry } from '@/lib/horizon-client'
import { createFaultyHorizonRead } from './helpers/fault-injection'

// Horizon reads in the withdrawal path (getAccountBalance, fee lookups) go
// through withHorizonReadRetry. These tests pin down which provider faults
// are retried and which surface immediately.

describe('Horizon fault injection', () => {
  it('retries a 504 and succeeds when the next attempt is healthy', async () => {
    const underlying = vi.fn().mockResolvedValue({ balances: [] })
    const faulty = createFaultyHorizonRead(underlying, {
      sequence: ['http-error', undefined],
    })

    const result = await withHorizonReadRetry(faulty.read)

    expect(result).toEqual({ balances: [] })
    expect(underlying).toHaveBeenCalledTimes(1)
  })

  it('retries a timeout then a rate-limit response before succeeding', async () => {
    const underlying = vi.fn().mockResolvedValue('ok')
    const faulty = createFaultyHorizonRead(underlying, {
      sequence: ['timeout', 'rate-limited', undefined],
    })

    await expect(withHorizonReadRetry(faulty.read)).resolves.toBe('ok')
    expect(underlying).toHaveBeenCalledTimes(1)
  })

  it('gives up after MAX attempts on persistent 5xx and throws the last error', async () => {
    const underlying = vi.fn()
    const faulty = createFaultyHorizonRead(underlying, { mode: 'http-error', status: 503 })

    await expect(withHorizonReadRetry(faulty.read)).rejects.toMatchObject({
      response: { status: 503 },
    })
    // 3 attempts total, all faulted — the real read never ran.
    expect(underlying).not.toHaveBeenCalled()
    expect(faulty.calls).toBe(0)
  })

  it('does not retry a non-retryable client error', async () => {
    const underlying = vi.fn()
    const faulty = createFaultyHorizonRead(underlying, { mode: 'client-error', status: 400 })

    await expect(withHorizonReadRetry(faulty.read)).rejects.toMatchObject({
      response: { status: 400 },
    })
    expect(faulty.calls).toBe(0)
  })

  it('does not retry a truncated/partial payload — it resolves as data', async () => {
    const underlying = vi.fn()
    const faulty = createFaultyHorizonRead(underlying, {
      mode: 'partial-payload',
      partialPayload: { id: 'acc-1' }, // account record missing balances/balance
    })

    // A partial payload is not an error to the retry layer; callers must
    // tolerate missing fields (this is the "truncated body" hazard).
    await expect(withHorizonReadRetry(faulty.read)).resolves.toEqual({ id: 'acc-1' })
    expect(underlying).not.toHaveBeenCalled()
  })

  it('passes through to the real read when no fault is configured', async () => {
    const underlying = vi.fn().mockResolvedValue('healthy')
    const faulty = createFaultyHorizonRead(underlying)

    await expect(withHorizonReadRetry(faulty.read)).resolves.toBe('healthy')
    expect(underlying).toHaveBeenCalledTimes(1)
    expect(faulty.calls).toBe(1)
  })
})
