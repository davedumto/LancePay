import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// API_KEY is captured at module load, so each test re-imports the module
// after stubbing the environment.
async function importModule() {
  vi.resetModules()
  return import('@/lib/exchange-rate')
}

function mockRateFetch(rate = 1600) {
  return vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ conversion_rates: { NGN: rate } }),
  })
}

describe('exchange-rate cache TTL', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', vi.fn())
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('pins the TTL constant to the documented 60 seconds', async () => {
    const { EXCHANGE_RATE_CACHE_TTL_MS } = await importModule()
    expect(EXCHANGE_RATE_CACHE_TTL_MS).toBe(60 * 1000)
  })

  it('fetches with a revalidate window derived from the same TTL', async () => {
    vi.stubEnv('EXCHANGE_RATE_API_KEY', 'key')
    const fetchMock = mockRateFetch(1550)
    vi.stubGlobal('fetch', fetchMock)
    const { getUsdToNgnRate } = await importModule()

    await getUsdToNgnRate()

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('exchangerate-api.com'),
      expect.objectContaining({ next: { revalidate: 60 } }),
    )
  })

  it('serves cached rates within the TTL and reports cache age and source', async () => {
    vi.stubEnv('EXCHANGE_RATE_API_KEY', 'key')
    const fetchMock = mockRateFetch(1550)
    vi.stubGlobal('fetch', fetchMock)
    const { getUsdToNgnRate, EXCHANGE_RATE_CACHE_TTL_MS } = await importModule()

    const first = await getUsdToNgnRate()
    expect(first).toMatchObject({ rate: 1550, fromCache: false, source: 'live', cacheAgeMs: 0 })

    vi.advanceTimersByTime(30_000)
    const second = await getUsdToNgnRate()
    expect(second.fromCache).toBe(true)
    expect(second.rate).toBe(1550)
    expect(second.source).toBe('cache')
    expect(second.cacheAgeMs).toBeGreaterThanOrEqual(30_000)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // Just past the TTL the rate is fetched again.
    vi.advanceTimersByTime(EXCHANGE_RATE_CACHE_TTL_MS)
    await getUsdToNgnRate()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('deduplicates concurrent cold calls into a single in-flight fetch', async () => {
    vi.stubEnv('EXCHANGE_RATE_API_KEY', 'key')
    let resolveFetch: (val: unknown) => void = () => {}
    const delayedPromise = new Promise((resolve) => {
      resolveFetch = resolve
    })
    const fetchMock = vi.fn().mockReturnValue(delayedPromise)
    vi.stubGlobal('fetch', fetchMock)
    const { getUsdToNgnRate } = await importModule()

    const calls = Array.from({ length: 10 }, () => getUsdToNgnRate())
    expect(fetchMock).toHaveBeenCalledTimes(1)

    resolveFetch({ ok: true, json: async () => ({ conversion_rates: { NGN: 1575.5 } }) })
    const results = await Promise.all(calls)

    expect(fetchMock).toHaveBeenCalledTimes(1)
    for (const res of results) {
      expect(res.rate).toBe(1575.5)
      expect(res.fromCache).toBe(false)
      expect(res.source).toBe('live')
    }
  })

  it('returns the fallback rate when no API key is configured', async () => {
    vi.stubEnv('EXCHANGE_RATE_API_KEY', '')
    const { getUsdToNgnRate } = await importModule()

    const result = await getUsdToNgnRate()
    expect(result).toMatchObject({ rate: 1600, fallback: true, source: 'fallback' })
    expect(vi.mocked(fetch)).not.toHaveBeenCalled()
  })

  it('falls back when the provider request fails on a cold cache', async () => {
    vi.stubEnv('EXCHANGE_RATE_API_KEY', 'key')
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, status: 500 }),
    )
    const { getUsdToNgnRate } = await importModule()

    const result = await getUsdToNgnRate()
    expect(result).toMatchObject({ rate: 1600, fallback: true, source: 'fallback' })
  })

  it('serves the stale cached rate with its real age when the provider fails after expiry', async () => {
    vi.stubEnv('EXCHANGE_RATE_API_KEY', 'key')
    const fetchMock = mockRateFetch(1700)
    vi.stubGlobal('fetch', fetchMock)
    const { getUsdToNgnRate, EXCHANGE_RATE_CACHE_TTL_MS } = await importModule()

    await getUsdToNgnRate()
    vi.advanceTimersByTime(EXCHANGE_RATE_CACHE_TTL_MS + 5_000)
    fetchMock.mockResolvedValue({ ok: false, status: 503 })

    const result = await getUsdToNgnRate()
    expect(result.rate).toBe(1700) // stale cache beats the hardcoded fallback
    expect(result.stale).toBe(true)
    expect(result.source).toBe('stale-cache')
    expect(result.fallback).toBeUndefined()
    expect(result.cacheAgeMs).toBeGreaterThanOrEqual(EXCHANGE_RATE_CACHE_TTL_MS)
  })

  it('returns no API key set when key is missing but serves stale cache if present', async () => {
    vi.stubEnv('EXCHANGE_RATE_API_KEY', 'key')
    const fetchMock = mockRateFetch(1620)
    vi.stubGlobal('fetch', fetchMock)
    const mod = await importModule()

    await mod.getUsdToNgnRate()
    vi.advanceTimersByTime(mod.EXCHANGE_RATE_CACHE_TTL_MS + 1_000)
    vi.stubEnv('EXCHANGE_RATE_API_KEY', '')

    const result = await mod.getUsdToNgnRate()
    expect(result.rate).toBe(1620)
    expect(result.source).toBe('stale-cache')
    expect(result.stale).toBe(true)
  })
})
