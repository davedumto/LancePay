import { afterEach, describe, expect, it, vi } from 'vitest'
import { Horizon } from '@stellar/stellar-sdk'
import {
  categorizeHorizonError,
  getHorizonServer,
  READ_TIMEOUT_MS,
  SUBMIT_TIMEOUT_MS,
  withHorizonReadRetry,
} from './horizon-client'

afterEach(() => {
  vi.useRealTimers()
})

describe('shared Horizon client', () => {
  it('caches server instances by URL', () => {
    const url = `https://horizon-${Math.random()}.example.test`
    expect(getHorizonServer(url)).toBe(getHorizonServer(url))
  })

  it.each([
    ['429', { response: { status: 429 } }],
    ['503', { response: { status: 503 } }],
    ['timeout', { code: 'ETIMEDOUT' }],
  ])('retries an idempotent read after %s', async (_label, error) => {
    vi.useFakeTimers()
    const read = vi.fn().mockRejectedValueOnce(error).mockResolvedValue('ok')
    const result = withHorizonReadRetry(read)

    await vi.runAllTimersAsync()
    await expect(result).resolves.toBe('ok')
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('does not retry non-transient read errors', async () => {
    const read = vi.fn().mockRejectedValue({ response: { status: 400 } })
    await expect(withHorizonReadRetry(read)).rejects.toMatchObject({
      response: { status: 400 },
    })
    expect(read).toHaveBeenCalledOnce()
  })

  it('does not retry a bad-sequence error — the caller must rebuild with a fresh sequence', async () => {
    const error = { response: { status: 400, data: { extras: { result_codes: { transaction: 'tx_bad_seq' } } } } }
    const read = vi.fn().mockRejectedValue(error)
    await expect(withHorizonReadRetry(read)).rejects.toBe(error)
    expect(read).toHaveBeenCalledOnce()
  })

  it('exhausts retries and surfaces the last error for sustained 5xx', async () => {
    vi.useFakeTimers()
    const error = { response: { status: 503 } }
    const read = vi.fn().mockRejectedValue(error)
    const result = withHorizonReadRetry(read)

    await vi.runAllTimersAsync()
    await expect(result).rejects.toBe(error)
    expect(read).toHaveBeenCalledTimes(3)
  })
})

describe('categorizeHorizonError', () => {
  it('categorizes tx_bad_seq as bad_sequence even alongside a 4xx status', () => {
    expect(
      categorizeHorizonError({
        response: { status: 400, data: { extras: { result_codes: { transaction: 'tx_bad_seq' } } } },
      }),
    ).toBe('bad_sequence')
  })

  it('categorizes ETIMEDOUT/ECONNABORTED as timeout', () => {
    expect(categorizeHorizonError({ code: 'ETIMEDOUT' })).toBe('timeout')
    expect(categorizeHorizonError({ code: 'ECONNABORTED' })).toBe('timeout')
  })

  it('categorizes 429 as rate_limited', () => {
    expect(categorizeHorizonError({ response: { status: 429 } })).toBe('rate_limited')
  })

  it('categorizes 404 as not_found', () => {
    expect(categorizeHorizonError({ response: { status: 404 } })).toBe('not_found')
  })

  it('categorizes 5xx as server_error and other 4xx as client_error', () => {
    expect(categorizeHorizonError({ response: { status: 502 } })).toBe('server_error')
    expect(categorizeHorizonError({ response: { status: 422 } })).toBe('client_error')
  })

  it('categorizes connection-level failures as network_error', () => {
    expect(categorizeHorizonError({ code: 'ECONNRESET' })).toBe('network_error')
    expect(categorizeHorizonError({ code: 'ENOTFOUND' })).toBe('network_error')
  })

  it('falls back to unknown for an unrecognized shape', () => {
    expect(categorizeHorizonError(new Error('boom'))).toBe('unknown')
    expect(categorizeHorizonError(undefined)).toBe('unknown')
  })
})

describe('read/submit timeouts', () => {
  it('wraps a hanging loadAccount in a timeout-categorized rejection after READ_TIMEOUT_MS', async () => {
    vi.useFakeTimers()
    const url = `https://horizon-${Math.random()}.example.test`
    const originalLoadAccount = Horizon.Server.prototype.loadAccount
    Horizon.Server.prototype.loadAccount = vi.fn(() => new Promise(() => {})) as any

    try {
      const server = getHorizonServer(url)
      const result = server.loadAccount('GABC')
      const assertion = expect(result).rejects.toMatchObject({ code: 'ETIMEDOUT' })
      await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS + 1)
      await assertion
    } finally {
      Horizon.Server.prototype.loadAccount = originalLoadAccount
    }
  })

  it('wraps a hanging submitTransaction in a timeout-categorized rejection after SUBMIT_TIMEOUT_MS, not READ_TIMEOUT_MS', async () => {
    vi.useFakeTimers()
    const url = `https://horizon-${Math.random()}.example.test`
    const originalSubmit = Horizon.Server.prototype.submitTransaction
    Horizon.Server.prototype.submitTransaction = vi.fn(() => new Promise(() => {})) as any

    try {
      const server = getHorizonServer(url)
      const result = server.submitTransaction({} as any)
      const assertion = expect(result).rejects.toMatchObject({ code: 'ETIMEDOUT' })

      // Not yet timed out at the read timeout.
      await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS + 1)
      let settled = false
      result.catch(() => {
        settled = true
      })
      await Promise.resolve()
      expect(settled).toBe(false)

      await vi.advanceTimersByTimeAsync(SUBMIT_TIMEOUT_MS - READ_TIMEOUT_MS)
      await assertion
    } finally {
      Horizon.Server.prototype.submitTransaction = originalSubmit
    }
  })

  it('SUBMIT_TIMEOUT_MS is longer than READ_TIMEOUT_MS', () => {
    expect(SUBMIT_TIMEOUT_MS).toBeGreaterThan(READ_TIMEOUT_MS)
  })
})
