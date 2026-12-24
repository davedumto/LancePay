import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const assertE2EBypassSafe = vi.fn()
const assertTreasuryWallet = vi.fn()

vi.mock('./lib/e2e-auth', () => ({ assertE2EBypassSafe }))
vi.mock('./lib/treasury', () => ({ assertTreasuryWallet }))

const originalEnv = { ...process.env }

describe('instrumentation.register', () => {
  beforeEach(() => {
    vi.resetModules()
    assertE2EBypassSafe.mockReset()
    assertTreasuryWallet.mockReset().mockResolvedValue(undefined)
  })

  afterEach(() => {
    process.env = { ...originalEnv }
  })

  it('does nothing outside the nodejs runtime', async () => {
    process.env.NEXT_RUNTIME = 'edge'
    const { register } = await import('./instrumentation')
    await register()
    expect(assertE2EBypassSafe).not.toHaveBeenCalled()
    expect(assertTreasuryWallet).not.toHaveBeenCalled()
  })

  it('checks the e2e bypass even outside production, but skips the treasury check', async () => {
    process.env.NEXT_RUNTIME = 'nodejs'
    process.env.NODE_ENV = 'development'
    const { register } = await import('./instrumentation')
    await register()
    expect(assertE2EBypassSafe).toHaveBeenCalledTimes(1)
    expect(assertTreasuryWallet).not.toHaveBeenCalled()
  })

  it('runs both checks in production', async () => {
    process.env.NEXT_RUNTIME = 'nodejs'
    process.env.NODE_ENV = 'production'
    const { register } = await import('./instrumentation')
    await register()
    expect(assertE2EBypassSafe).toHaveBeenCalledTimes(1)
    expect(assertTreasuryWallet).toHaveBeenCalledTimes(1)
  })

  it('propagates a thrown E2E bypass error in production instead of booting', async () => {
    process.env.NEXT_RUNTIME = 'nodejs'
    process.env.NODE_ENV = 'production'
    assertE2EBypassSafe.mockImplementation(() => {
      throw new Error('E2E bypass set in production')
    })
    const { register } = await import('./instrumentation')
    await expect(register()).rejects.toThrow('E2E bypass set in production')
    expect(assertTreasuryWallet).not.toHaveBeenCalled()
  })
})
