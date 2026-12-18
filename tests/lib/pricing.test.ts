import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PRICE_CACHE_TTL_MS,
  PRICE_FAILURE_COOLDOWN_MS,
  PRICE_REQUEST_TIMEOUT_MS,
  PRICE_STALE_TTL_MS,
  calculatePortfolioValue,
  getAssetPrice,
  getAssetPrices,
} from '@/lib/pricing'
import { COINGECKO_IDS, PRICING_CONFIG_AS_OF, PROXY_ASSETS } from '@/lib/pricing-config'
import type { AssetBalance } from '@/lib/stellar'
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

function quotes(body: unknown) {
  fetchMock.mockResolvedValue({ ok: true, json: async () => body })
}

function holding(code: string | undefined, balance: string, type = 'credit_alphanum4') {
  return { asset_type: type, asset_code: code, balance } as AssetBalance
}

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
      XLM: { price: 0.1, change24h: 1.5, currency: 'USD', source: 'live', unpriced: false, isEstimate: false },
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

  it('requests proxy underlyings in the shared batch and serves proxies from the cache', async () => {
    await xlmPrice()
    const prices = await getAssetPrices([{ code: 'yXLM' }, { code: 'YUSDC' }])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(prices.yXLM).toMatchObject({ price: 0.1, source: 'proxy', isEstimate: true, proxyFor: 'XLM' })
    expect(prices.YUSDC).toMatchObject({ price: 1, source: 'proxy', isEstimate: true, proxyFor: 'USDC' })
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

    expect(await xlmPrice()).toBeNull()
    expect(timeout).toHaveBeenCalledWith(PRICE_REQUEST_TIMEOUT_MS)
  })

  it('serves stale prices when rate limited, until they are too old', async () => {
    await xlmPrice()
    fetchMock.mockImplementation(rateLimited)

    vi.setSystemTime(START + PRICE_CACHE_TTL_MS)
    expect(await xlmPrice()).toBe(0.1)
    expect(fetchMock).toHaveBeenCalledTimes(2)

    vi.setSystemTime(START + PRICE_STALE_TTL_MS + 1)
    expect(await xlmPrice()).toBeNull()
  })

  it('backs off after a failure and then recovers', async () => {
    fetchMock.mockImplementationOnce(rateLimited)
    expect(await xlmPrice()).toBeNull()
    expect(await xlmPrice()).toBeNull()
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

    expect(await xlmPrice()).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(logger.error).toHaveBeenCalled()
  })
})

describe('lib/pricing', () => {
  beforeEach(() => {
    quotes({ stellar: { usd: 0.5, usd_24h_change: 1.2 }, 'usd-coin': { usd: 1 } })
  })

  it('marks a directly quoted asset as live', async () => {
    expect(await getAssetPrice('XLM', undefined)).toEqual({
      price: 0.5, change24h: 1.2, currency: 'USD', source: 'live', unpriced: false, isEstimate: false,
    })
  })

  it('marks proxy prices as estimates of the underlying asset', async () => {
    const prices = await getAssetPrices([{ code: 'yXLM' }, { code: 'YUSDC' }])
    expect(prices.yXLM).toMatchObject({ price: 0.5, source: 'proxy', isEstimate: true, proxyFor: 'XLM' })
    expect(prices.YUSDC).toMatchObject({ price: 1, source: 'proxy', isEstimate: true, proxyFor: 'USDC' })
  })

  it.each(['ARST', 'BRL', 'GHS', 'KES', 'NOPE', 'constructor'])(
    'returns null and the unpriced flag for %s without calling the price API',
    async (code) => {
      expect(await getAssetPrice(code, 'GISSUER')).toMatchObject({ price: null, unpriced: true, isEstimate: false })
      expect(fetchMock).not.toHaveBeenCalled()
    },
  )

  it.each([
    ['an HTTP error', () => fetchMock.mockResolvedValue({ ok: false, statusText: 'Too Many Requests' })],
    ['a network failure', () => fetchMock.mockRejectedValue(new Error('offline'))],
    ['a missing quote', () => quotes({})],
  ])('reports assets as unpriced, not zero, on %s', async (_name, arrange) => {
    arrange()
    expect(await getAssetPrice('XLM', undefined)).toMatchObject({ price: null, unpriced: true })
  })

  it('points every proxy at an asset with a real source and dates the config', () => {
    for (const underlying of Object.values(PROXY_ASSETS)) expect(COINGECKO_IDS).toHaveProperty(underlying)
    expect(PRICING_CONFIG_AS_OF).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  describe('calculatePortfolioValue', () => {
    it('values priced assets with no caveats', async () => {
      expect(await calculatePortfolioValue([holding(undefined, '10', 'native'), holding('USDC', '5')])).toEqual({
        total: 10, currency: 'USD', isEstimate: false, estimatedAssets: [], unpricedAssets: [],
      })
      expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    it('includes proxy-priced assets and flags the total as an estimate', async () => {
      const value = await calculatePortfolioValue([holding('USDC', '5'), holding('yXLM', '4')])
      expect(value).toMatchObject({ total: 7, isEstimate: true, estimatedAssets: ['yXLM'], unpricedAssets: [] })
    })

    it('leaves unpriced assets out of the total and lists them', async () => {
      const value = await calculatePortfolioValue([holding('USDC', '5'), holding('KES', '1000')])
      expect(value).toMatchObject({ total: 5, isEstimate: false, unpricedAssets: ['KES'] })
    })

    it('lists every asset as unpriced when the price API is down', async () => {
      fetchMock.mockRejectedValue(new Error('offline'))
      const value = await calculatePortfolioValue([holding('XLM', '5', 'native')])
      expect(value).toMatchObject({ total: 0, unpricedAssets: ['XLM'] })
    })

    it('ignores pool shares and empty trustlines', async () => {
      const value = await calculatePortfolioValue([
        holding(undefined, '99', 'liquidity_pool_shares'), holding('GHS', '0'), holding('USDC', '1'),
      ])
      expect(value).toMatchObject({ total: 1, unpricedAssets: [] })
    })
  })
})
