import { afterEach, describe, expect, it, vi } from 'vitest'
import { getHorizonServer, withHorizonReadRetry } from './horizon-client'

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
})