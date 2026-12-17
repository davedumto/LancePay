import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PRICE_CACHE_TTL_MS,
  PRICE_FAILURE_COOLDOWN_MS,
  PRICE_REQUEST_TIMEOUT_MS,
  PRICE_STALE_TTL_MS,
  calculatePortfolioValue,
  getAssetPrices,
} from '@/lib/pricing'
import { logger } from '@/lib/logger'
import { sharedCache } from '@/lib/shared-cache'

const START = new Date('2026-01-01T00:00:00Z').getTime()
const fetchMock = vi.fn()

function priceResponse(xlm: number) {
  return Response.json({
    stellar: { usd: xlm, usd_24h_change: 1.5 },
    'usd-coin': { usd: 1, usd_24h_change: 0 },
  })
}

const xlmPrice = async () => (await getAssetPrices([{ code: 'XLM' }])).XLM?.price
const requestUrl = (call = 0) => new URL(fetchMock.mock.calls[call][0])

beforeEach(() => {
  vi.useFakeTimers({ now: START, toFake: ['Date'] })
  sharedCache.clear()
  fetchMock.mockReset().mockImplementation(async () => priceResponse(0.1))
  vi.stubGlobal('fetch', fetchMock)
  vi.stubEnv('COINGECKO_API_URL', '')
  vi.stubEnv('COINGECKO_PRO_API_KEY', '')
  vi.spyOn(logger, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('getAssetPrices caching', () => {
  it('serves repeat lookups from the cache until the TTL passes', async () => {
    expect(await getAssetPrices([{ code: 'XLM' }])).toEqual({
      XLM: { price: 0.1, change24h: 1.5, currency: 'USD' },
    })
    await xlmPrice()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    fetchMock.mockImplementation(async () => priceResponse(0.2))
    vi.setSystemTime(START + PRICE_CACHE_TTL_MS)
    expect(await xlmPrice()).toBe(0.2)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('batches every id into one request shared by concurrent and later lookups', async () => {
    await Promise.all([xlmPrice(), getAssetPrices([{ code: 'USDC' }])])
    await calculatePortfolioValue([
      { asset_type: 'native', balance: '10' },
      { asset_type: 'credit_alphanum4', asset_code: 'USDC', balance: '5' },
    ])

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const ids = requestUrl().searchParams.get('ids')!.split(',')
    expect(ids).toEqual(expect.arrayContaining(['stellar', 'usd-coin', 'bitcoin']))
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('caches each currency separately', async () => {
    await getAssetPrices([{ code: 'XLM' }], 'USD')
    await getAssetPrices([{ code: 'XLM' }], 'EUR')
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(requestUrl(1).searchParams.get('vs_currencies')).toBe('eur')
  })

  it('does not call CoinGecko for assets with only a fallback price', async () => {
    const prices = await getAssetPrices([{ code: 'KES' }, { code: 'UNKNOWN' }])
    expect(prices.KES.price).toBe(0.007)
    expect(prices.UNKNOWN.price).toBe(0)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('getAssetPrices upstream failures', () => {
  const rateLimited = async () => new Response('', { status: 429 })

  it('aborts a slow upstream', async () => {
    const realTimeout = AbortSignal.timeout.bind(AbortSignal)
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => realTimeout(5))
    fetchMock.mockImplementation(
      (_url: string, { signal }: RequestInit) =>
        new Promise((_resolve, reject) => {
          signal!.addEventListener('abort', () => reject(signal!.reason))
        }),
    )

    expect(await xlmPrice()).toBeUndefined()
    expect(timeout).toHaveBeenCalledWith(PRICE_REQUEST_TIMEOUT_MS)
  })

  it('serves stale prices when rate limited, until they are too old', async () => {
    await xlmPrice()
    fetchMock.mockImplementation(rateLimited)

    vi.setSystemTime(START + PRICE_CACHE_TTL_MS)
    expect(await xlmPrice()).toBe(0.1)
    expect(fetchMock).toHaveBeenCalledTimes(2)

    vi.setSystemTime(START + PRICE_STALE_TTL_MS + 1)
    expect(await xlmPrice()).toBeUndefined()
  })

  it('backs off after a failure and then recovers', async () => {
    fetchMock.mockImplementationOnce(rateLimited)
    expect(await xlmPrice()).toBeUndefined()
    expect(await xlmPrice()).toBeUndefined()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    vi.setSystemTime(START + PRICE_FAILURE_COOLDOWN_MS + 1)
    expect(await xlmPrice()).toBe(0.1)
  })
})

describe('CoinGecko configuration', () => {
  const sentHeaders = () => fetchMock.mock.calls[0][1].headers

  it('uses the public API without a key by default', async () => {
    await xlmPrice()
    expect(requestUrl().origin).toBe('https://api.coingecko.com')
    expect(sentHeaders()).toEqual({})
  })

  it('sends the Pro key header to the Pro API', async () => {
    vi.stubEnv('COINGECKO_PRO_API_KEY', 'pro-key')
    await xlmPrice()
    expect(requestUrl().origin).toBe('https://pro-api.coingecko.com')
    expect(sentHeaders()).toEqual({ 'x-cg-pro-api-key': 'pro-key' })
  })

  it('accepts a configured URL with a trailing slash', async () => {
    vi.stubEnv('COINGECKO_API_URL', 'https://prices.example.com/v3/')
    await xlmPrice()
    expect(requestUrl().pathname).toBe('/v3/simple/price')
  })

  it.each([
    ['a malformed URL', 'not a url', ''],
    ['a non-HTTP URL', 'ftp://prices.example.com', ''],
    ['a Pro key over plain http', 'http://prices.example.com', 'pro-key'],
    ['a Pro key with the public host', 'https://api.coingecko.com/api/v3', 'pro-key'],
  ])('refuses %s without sending a request', async (_label, url, key) => {
    vi.stubEnv('COINGECKO_API_URL', url)
    vi.stubEnv('COINGECKO_PRO_API_KEY', key)

    expect(await xlmPrice()).toBeUndefined()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(logger.error).toHaveBeenCalled()
  })
})
