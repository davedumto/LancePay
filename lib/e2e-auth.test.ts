import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn() } }))

import {
  E2EBypassInProductionError,
  e2eTestClaims,
  isE2ETestModeEnabled,
  mintE2ETestToken,
} from './e2e-auth'
import { logger } from '@/lib/logger'

function env(overrides: Partial<NodeJS.ProcessEnv>): NodeJS.ProcessEnv {
  return { ...process.env, E2E_TEST_MODE: undefined, NODE_ENV: 'test', ...overrides } as NodeJS.ProcessEnv
}

describe('isE2ETestModeEnabled — environment combinations', () => {
  it('disabled: variable unset, any NODE_ENV', () => {
    expect(isE2ETestModeEnabled(env({ NODE_ENV: 'development' }))).toBe(false)
    expect(isE2ETestModeEnabled(env({ NODE_ENV: 'test' }))).toBe(false)
    expect(isE2ETestModeEnabled(env({ NODE_ENV: 'production' }))).toBe(false)
  })

  it('enabled: variable set to "1" in development', () => {
    expect(isE2ETestModeEnabled(env({ E2E_TEST_MODE: '1', NODE_ENV: 'development' }))).toBe(true)
  })

  it('enabled: variable set to "1" in test', () => {
    expect(isE2ETestModeEnabled(env({ E2E_TEST_MODE: '1', NODE_ENV: 'test' }))).toBe(true)
  })

  it('disabled: variable set to "1" but NODE_ENV is production', () => {
    expect(isE2ETestModeEnabled(env({ E2E_TEST_MODE: '1', NODE_ENV: 'production' }))).toBe(false)
  })

  it('disabled: variable set to a truthy-looking but non-"1" value', () => {
    expect(isE2ETestModeEnabled(env({ E2E_TEST_MODE: 'true', NODE_ENV: 'development' }))).toBe(false)
  })
})

describe('assertE2EBypassSafe — environment combinations', () => {
  // The "already warned this process" flag is module-level state (intentional:
  // it's meant to warn once per server boot, not once per call) — reset the
  // module between tests so each case observes a fresh process.
  beforeEach(() => {
    vi.resetModules()
    vi.mocked(logger.warn).mockClear()
  })

  it('does nothing when the variable is unset, any NODE_ENV', async () => {
    const { assertE2EBypassSafe } = await import('./e2e-auth')
    expect(() => assertE2EBypassSafe(env({ NODE_ENV: 'production' }))).not.toThrow()
    expect(logger.warn).not.toHaveBeenCalled()
  })

  it('throws E2EBypassInProductionError when set with NODE_ENV=production', async () => {
    const { assertE2EBypassSafe } = await import('./e2e-auth')
    expect(() => assertE2EBypassSafe(env({ E2E_TEST_MODE: '1', NODE_ENV: 'production' }))).toThrow(
      E2EBypassInProductionError
    )
  })

  it('does not throw and warns when set in development', async () => {
    const { assertE2EBypassSafe } = await import('./e2e-auth')
    expect(() => assertE2EBypassSafe(env({ E2E_TEST_MODE: '1', NODE_ENV: 'development' }))).not.toThrow()
    expect(logger.warn).toHaveBeenCalled()
  })

  it('does not throw and warns when set in test', async () => {
    const { assertE2EBypassSafe } = await import('./e2e-auth')
    expect(() => assertE2EBypassSafe(env({ E2E_TEST_MODE: '1', NODE_ENV: 'test' }))).not.toThrow()
    expect(logger.warn).toHaveBeenCalled()
  })

  it('only warns once across repeated calls within the same process', async () => {
    const { assertE2EBypassSafe } = await import('./e2e-auth')
    assertE2EBypassSafe(env({ E2E_TEST_MODE: '1', NODE_ENV: 'development' }))
    assertE2EBypassSafe(env({ E2E_TEST_MODE: '1', NODE_ENV: 'development' }))
    expect(logger.warn).toHaveBeenCalledTimes(1)
  })
})

describe('e2eTestClaims', () => {
  const originalEnv = { ...process.env }

  afterEach(() => {
    process.env = { ...originalEnv }
  })

  it('returns null when e2e mode is disabled', () => {
    process.env.NODE_ENV = 'production'
    process.env.E2E_TEST_MODE = '1'
    expect(e2eTestClaims(mintE2ETestToken('user-1'))).toBeNull()
  })

  it('returns claims for a well-formed token when enabled', () => {
    process.env.NODE_ENV = 'test'
    process.env.E2E_TEST_MODE = '1'
    const claims = e2eTestClaims(mintE2ETestToken('privy-user-1'))
    expect(claims).toEqual({ userId: 'privy-user-1' })
  })

  it('returns null for a token missing the e2e prefix', () => {
    process.env.NODE_ENV = 'test'
    process.env.E2E_TEST_MODE = '1'
    expect(e2eTestClaims('not-an-e2e-token')).toBeNull()
  })

  it('returns null for an e2e-prefixed token with an empty id', () => {
    process.env.NODE_ENV = 'test'
    process.env.E2E_TEST_MODE = '1'
    expect(e2eTestClaims('e2e-test-')).toBeNull()
  })
})
