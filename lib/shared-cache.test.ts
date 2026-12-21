import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SharedCache } from './shared-cache'

describe('SharedCache basic get/set', () => {
  let cache: SharedCache

  beforeEach(() => {
    cache = new SharedCache()
  })

  it('returns null for a missing key', () => {
    expect(cache.get('missing')).toBeNull()
  })

  it('stores and retrieves a value', () => {
    cache.set('key', { a: 1 })
    expect(cache.get('key')).toEqual({ a: 1 })
  })

  it('overwrites an existing key', () => {
    cache.set('key', 'first')
    cache.set('key', 'second')
    expect(cache.get('key')).toBe('second')
  })

  it('delete removes a key', () => {
    cache.set('key', 'value')
    expect(cache.delete('key')).toBe(true)
    expect(cache.get('key')).toBeNull()
  })

  it('delete on a missing key returns false', () => {
    expect(cache.delete('missing')).toBe(false)
  })

  it('clear empties the store and resets counters', () => {
    cache.set('a', 1)
    cache.get('a')
    cache.get('missing')
    cache.clear()
    expect(cache.get('a')).toBeNull()
    expect(cache.stats()).toEqual({ size: 0, hits: 0, misses: 0, evicted: 0 })
  })

  it('getEntry distinguishes a stored null from a miss', () => {
    cache.set('nullable', null)
    expect(cache.getEntry('nullable')).toEqual({ found: true, value: null })
    expect(cache.getEntry('absent')).toEqual({ found: false })
  })

  it('has returns true for a stored null and false for a missing key', () => {
    cache.set('nullable', null)
    expect(cache.has('nullable')).toBe(true)
    expect(cache.has('absent')).toBe(false)
  })

  it('get returns null for a stored null value (cannot distinguish from a miss)', () => {
    cache.set('nullable', null)
    expect(cache.get('nullable')).toBeNull()
  })

  it('stats tracks hits and misses', () => {
    cache.set('a', 1)
    cache.get('a')
    cache.get('a')
    cache.get('missing')
    const stats = cache.stats()
    expect(stats.hits).toBe(2)
    expect(stats.misses).toBe(1)
    expect(stats.size).toBe(1)
  })
})

describe('SharedCache TTL expiry', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('returns a value before its TTL elapses', () => {
    const cache = new SharedCache()
    cache.set('key', 'value', 1000)
    vi.advanceTimersByTime(999)
    expect(cache.get('key')).toBe('value')
  })

  it('expires a value lazily on read once its TTL elapses', () => {
    const cache = new SharedCache()
    cache.set('key', 'value', 1000)
    vi.advanceTimersByTime(1001)
    expect(cache.get('key')).toBeNull()
  })

  it('treats a missing ttlMs as no expiry', () => {
    const cache = new SharedCache()
    cache.set('key', 'value')
    vi.advanceTimersByTime(1000 * 60 * 60 * 24)
    expect(cache.get('key')).toBe('value')
  })

  it('a lazily-expired read counts as a miss and removes the entry', () => {
    const cache = new SharedCache()
    cache.set('key', 'value', 1000)
    vi.advanceTimersByTime(1001)
    cache.get('key')
    expect(cache.stats()).toMatchObject({ size: 0, misses: 1 })
  })

  it('sweeps expired entries during a write, at most once per sweepIntervalMs', () => {
    const cache = new SharedCache({ sweepIntervalMs: 5000 })
    cache.set('a', 1, 1000)
    cache.set('b', 2, 1000)

    vi.advanceTimersByTime(1500)
    // This write triggers the sweep (>= sweepIntervalMs since start).
    cache.set('c', 3)

    expect(cache.stats().size).toBe(1)
    expect(cache.stats().evicted).toBe(2)
  })

  it('does not sweep again before sweepIntervalMs has passed', () => {
    const cache = new SharedCache({ sweepIntervalMs: 5000 })
    cache.set('a', 1, 1000)
    vi.advanceTimersByTime(1500)
    cache.set('b', 2) // triggers first sweep, evicts 'a'
    expect(cache.stats().evicted).toBe(1)

    cache.set('c', 3, 1) // would be expired by the next check...
    vi.advanceTimersByTime(10)
    cache.set('d', 4) // ...but sweepIntervalMs hasn't elapsed since the last sweep
    expect(cache.stats().evicted).toBe(1)
  })
})

describe('SharedCache size-bounded eviction', () => {
  it('evicts the least-recently-used entry once maxSize is exceeded', () => {
    const cache = new SharedCache({ maxSize: 2 })
    cache.set('a', 1)
    cache.set('b', 2)
    cache.set('c', 3)

    expect(cache.get('a')).toBeNull()
    expect(cache.get('b')).toBe(2)
    expect(cache.get('c')).toBe(3)
    expect(cache.stats()).toMatchObject({ size: 2, evicted: 1 })
  })

  it('a read refreshes recency so a recently-read key survives eviction', () => {
    const cache = new SharedCache({ maxSize: 2 })
    cache.set('a', 1)
    cache.set('b', 2)
    cache.get('a') // 'a' is now more recently used than 'b'
    cache.set('c', 3) // should evict 'b', not 'a'

    expect(cache.get('a')).toBe(1)
    expect(cache.get('b')).toBeNull()
    expect(cache.get('c')).toBe(3)
  })

  it('overwriting an existing key does not count as overflow', () => {
    const cache = new SharedCache({ maxSize: 2 })
    cache.set('a', 1)
    cache.set('b', 2)
    cache.set('a', 'updated')
    expect(cache.stats().size).toBe(2)
    expect(cache.get('a')).toBe('updated')
    expect(cache.get('b')).toBe(2)
  })
})

describe('SharedCache namespacing', () => {
  it('isolates identical raw keys from two different namespaces', () => {
    const cache = new SharedCache()
    const flags = cache.namespace('feature-flags')
    const killSwitches = cache.namespace('kill-switches')

    flags.set('billing', 'on')
    killSwitches.set('billing', 'engaged')

    expect(flags.get('billing')).toBe('on')
    expect(killSwitches.get('billing')).toBe('engaged')
  })

  it('shares the underlying size cap and eviction counters across namespaces', () => {
    const cache = new SharedCache({ maxSize: 2 })
    const a = cache.namespace('a')
    const b = cache.namespace('b')

    a.set('x', 1)
    b.set('x', 2)
    b.set('y', 3) // overflows the shared maxSize of 2

    expect(cache.stats()).toMatchObject({ size: 2, evicted: 1 })
  })

  it('delete and has operate within the namespace only', () => {
    const cache = new SharedCache()
    const a = cache.namespace('a')
    const b = cache.namespace('b')

    a.set('key', 'value')
    b.set('key', 'other')
    a.delete('key')

    expect(a.has('key')).toBe(false)
    expect(b.has('key')).toBe(true)
  })

  it('getEntry distinguishes a stored null from a miss within a namespace', () => {
    const cache = new SharedCache()
    const ns = cache.namespace('ns')
    ns.set('nullable', null)
    expect(ns.getEntry('nullable')).toEqual({ found: true, value: null })
    expect(ns.getEntry('absent')).toEqual({ found: false })
  })
})
