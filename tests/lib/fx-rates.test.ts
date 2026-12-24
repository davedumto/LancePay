import { describe, it, expect } from 'vitest'
import { Decimal } from '@prisma/client/runtime/library'
import { serializeFxRate } from '@/lib/fx-rates'

function snapshot(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 'snap-1',
    fromCurrency: 'USD',
    toCurrency: 'NGN',
    rate: new Decimal(1550),
    source: 'exchangerate-api',
    capturedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  } as never
}

describe('serializeFxRate source', () => {
  it('surfaces the snapshot provider as the top-level source', () => {
    const result = serializeFxRate({ snapshot: snapshot(), inverted: false })
    expect(result.source).toBe('exchangerate-api')
    expect(result.snapshot?.source).toBe('exchangerate-api')
  })

  it('reports same-currency when no snapshot was needed', () => {
    const result = serializeFxRate({ snapshot: null, inverted: false })
    expect(result.source).toBe('same-currency')
    expect(result.snapshot).toBeNull()
  })
})
