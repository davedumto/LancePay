import { beforeEach, describe, expect, it, vi } from 'vitest'

const warn = vi.hoisted(() => vi.fn())
vi.mock('@/lib/logger', () => ({ logger: { warn } }))
vi.mock('@/lib/db', () => ({ prisma: {} }))

import { fxLockMaxSnapshotAgeMs, fxLockTtlMs } from '@/lib/invoice-fx-lock'

const MINUTE = 60_000
const env = (values: Record<string, string>) => values as unknown as NodeJS.ProcessEnv

describe.each([
  { name: 'INVOICE_FX_LOCK_TTL_MINUTES', read: fxLockTtlMs, min: 15, max: 10_080, fallback: 1440 },
  { name: 'INVOICE_FX_LOCK_MAX_SNAPSHOT_AGE_MINUTES', read: fxLockMaxSnapshotAgeMs, min: 5, max: 1440, fallback: 60 },
])('$name', ({ name, read, min, max, fallback }) => {
  beforeEach(() => warn.mockClear())

  it('uses the default when unset or blank, without logging', () => {
    expect(read(env({}))).toBe(fallback * MINUTE)
    expect(read(env({ [name]: ' ' }))).toBe(fallback * MINUTE)
    expect(warn).not.toHaveBeenCalled()
  })

  it('accepts values within the bounds, inclusive', () => {
    for (const minutes of [min, min + 1, max]) {
      expect(read(env({ [name]: String(minutes) }))).toBe(minutes * MINUTE)
    }
    expect(warn).not.toHaveBeenCalled()
  })

  it.each([
    ['below', '1', min],
    ['above', '99999999', max],
    ['far above any safe integer', '9'.repeat(400), max],
  ])('clamps a value %s the bounds and logs it', (_case, configured, expected) => {
    expect(read(env({ [name]: configured }))).toBe(expected * MINUTE)
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ setting: name, configured, using: expected }),
      expect.stringContaining('clamped'),
    )
  })

  it.each(['0', '-5', '1.5', '5d', 'abc'])('falls back to the default for %s and logs it', (configured) => {
    expect(read(env({ [name]: configured }))).toBe(fallback * MINUTE)
    expect(warn).toHaveBeenCalledTimes(1)
  })
})
