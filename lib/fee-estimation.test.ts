import { beforeEach, describe, expect, it, vi } from 'vitest'
import { logger } from '@/lib/logger'

const { feeStats } = vi.hoisted(() => ({ feeStats: vi.fn() }))

vi.mock('./horizon-client', () => ({
  getHorizonServer: () => ({ feeStats }),
  withHorizonReadRetry: (read: () => Promise<unknown>) => read(),
}))

vi.mock('./server-env', () => ({
  getServerEnv: () => ({ horizonUrl: 'https://horizon-testnet.stellar.org', maxFee: 200 }),
}))

import { clearFeeCache, getDynamicFee, getFeeStats } from './fee-estimation'

const normalStats = {
  last_ledger_base_fee: '100',
  min_accepted_fee: '100',
  mode_accepted_fee: '100',
  p10_accepted_fee: '100',
  p50_accepted_fee: '100',
  p95_accepted_fee: '100',
}

beforeEach(() => {
  clearFeeCache()
  feeStats.mockReset()
  vi.spyOn(logger, 'warn').mockImplementation(() => {})
  vi.spyOn(logger, 'error').mockImplementation(() => {})
})

describe('fee estimation', () => {
  it('caches fee stats from the monitoring path for dynamic-fee callers', async () => {
    feeStats.mockResolvedValue(normalStats)

    const first = await getFeeStats()
    const fee = await getDynamicFee()

    expect(first).toMatchObject({ current_fee: '150', cached: false, cap_active: false })
    expect(fee).toBe('150')
    expect(feeStats).toHaveBeenCalledOnce()
  })

  it('applies the surge multiplier to an elevated mode fee while staying under the cap', async () => {
    feeStats.mockResolvedValue({ ...normalStats, mode_accepted_fee: '120', min_accepted_fee: '100' })

    await expect(getDynamicFee()).resolves.toBe('180')
    await expect(getFeeStats()).resolves.toMatchObject({ current_fee: '180', cap_active: false })
    expect(logger.warn).not.toHaveBeenCalled()
  })

  it('warns when the configured maximum clamps the computed fee', async () => {
    feeStats.mockResolvedValue({ ...normalStats, mode_accepted_fee: '500' })

    await expect(getDynamicFee()).resolves.toBe('200')
    await expect(getFeeStats()).resolves.toMatchObject({
      current_fee: '200',
      cached: true,
      cap_active: true,
    })
    expect(logger.warn).toHaveBeenCalledWith(
      { calculatedFee: 750, maxFee: 200 },
      'Dynamic Stellar fee clamped to configured maximum',
    )
  })

  it('falls back to the default fee when Horizon fails', async () => {
    feeStats.mockRejectedValue(new Error('Horizon unavailable'))

    await expect(getDynamicFee()).resolves.toBe('100')
    await expect(getFeeStats()).resolves.toMatchObject({
      current_fee: '100',
      stats: null,
      cached: false,
      cap_active: false,
    })
  })
})