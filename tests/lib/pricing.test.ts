import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { calculatePortfolioValue, getAssetPrice, getAssetPrices } from '@/lib/pricing'
import { COINGECKO_IDS, PRICING_CONFIG_AS_OF, PROXY_ASSETS } from '@/lib/pricing-config'
import type { AssetBalance } from '@/lib/stellar'

const fetchMock = vi.fn()

function quotes(body: unknown) {
  fetchMock.mockResolvedValue({ ok: true, json: async () => body })
}

function holding(code: string | undefined, balance: string, type = 'credit_alphanum4') {
  return { asset_type: type, asset_code: code, balance } as AssetBalance
}

describe('lib/pricing', () => {
  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    quotes({ stellar: { usd: 0.5, usd_24h_change: 1.2 }, 'usd-coin': { usd: 1 } })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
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
