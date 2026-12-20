import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const store = new Map<string, { value: string; updatedBy: string | null }>()
let dbShouldFail = false

vi.mock('@/lib/db', () => ({
  prisma: {
    systemConfig: {
      findUnique: vi.fn(async ({ where }: { where: { key: string } }) => {
        if (dbShouldFail) throw new Error('db down')
        const row = store.get(where.key)
        return row ? { key: where.key, ...row } : null
      }),
      upsert: vi.fn(async ({ where, create, update }: any) => {
        if (dbShouldFail) throw new Error('db down')
        const existing = store.get(where.key)
        const row = existing
          ? { ...existing, ...update }
          : { value: create.value, updatedBy: create.updatedBy ?? null }
        store.set(where.key, row)
        return { key: where.key, ...row }
      }),
    },
  },
}))

import {
  getEffectiveLogLevel,
  setRuntimeLogLevel,
  resetRuntimeLogLevelCache,
  getEnvLogLevel,
  logger,
} from '@/lib/logger'

const KEY = 'runtime.logLevel'
const originalLevel = logger.level
const originalEnv = process.env.LOG_LEVEL

beforeEach(() => {
  store.clear()
  dbShouldFail = false
  resetRuntimeLogLevelCache()
  delete process.env.LOG_LEVEL
})

afterEach(() => {
  logger.level = originalLevel
  if (originalEnv === undefined) delete process.env.LOG_LEVEL
  else process.env.LOG_LEVEL = originalEnv
  resetRuntimeLogLevelCache()
})

describe('runtime log level store', () => {
  it('persists the level and the actor who changed it', async () => {
    await setRuntimeLogLevel('debug', 'admin@example.com')

    expect(store.get(KEY)).toEqual({ value: 'debug', updatedBy: 'admin@example.com' })
    expect(logger.level).toBe('debug')
  })

  it('is readable by a fresh reader (other serverless instance)', async () => {
    await setRuntimeLogLevel('warn', 'admin@example.com')
    resetRuntimeLogLevelCache() // simulate a different instance with cold cache

    await expect(getEffectiveLogLevel()).resolves.toBe('warn')
    expect(logger.level).toBe('warn')
  })

  it('falls back to the env level when no override is stored', async () => {
    process.env.LOG_LEVEL = 'error'
    resetRuntimeLogLevelCache()

    await expect(getEffectiveLogLevel()).resolves.toBe('error')
  })

  it('caches reads and re-reads the store after the TTL expires', async () => {
    vi.useFakeTimers()
    try {
      const { prisma } = await import('@/lib/db')
      await setRuntimeLogLevel('info', 'admin@example.com')
      resetRuntimeLogLevelCache()

      await getEffectiveLogLevel()
      await getEffectiveLogLevel()
      expect(vi.mocked(prisma.systemConfig.findUnique)).toHaveBeenCalledTimes(1)

      // Simulate another instance changing the level
      store.set(KEY, { value: 'debug', updatedBy: 'other@example.com' })

      // Still cached inside the TTL
      await expect(getEffectiveLogLevel()).resolves.toBe('info')

      // After the TTL the store is re-read and the level converges
      vi.setSystemTime(Date.now() + 16_000)
      await expect(getEffectiveLogLevel()).resolves.toBe('debug')
      expect(logger.level).toBe('debug')
    } finally {
      vi.useRealTimers()
    }
  })

  it('degrades to the env level when the store is unreachable', async () => {
    process.env.LOG_LEVEL = 'fatal'
    dbShouldFail = true
    resetRuntimeLogLevelCache()

    await expect(getEffectiveLogLevel()).resolves.toBe('fatal')
    expect(getEnvLogLevel()).toBe('fatal')
  })
})
