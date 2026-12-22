import { describe, it, expect, vi } from 'vitest'
import fc from 'fast-check'

vi.mock('@/lib/db', () => ({ prisma: {} }))
vi.mock('@/lib/auth', () => ({ verifyApiKey: vi.fn() }))
vi.mock('@/lib/persisted-queries', () => ({ getPersistedQuery: vi.fn() }))
vi.mock('@/lib/rate-limit', () => ({
  RouteRateLimiter: class {
    check() {
      return { allowed: true }
    }
  },
}))

import { parseInvoiceFilterDefinition } from '@/lib/saved-filters'
import { analyzeQuery } from '@/app/api/graphql/route'

// Adversarial/fuzz coverage for the two untrusted-input parsers. Both must
// return typed rejections (or a result) — never throw — and stay bounded on
// pathological input. Fixed seed keeps runs reproducible.

const RUNS = { numRuns: 300, seed: 0xf02 }

/** Arbitrary JSON-ish value with controllable nesting depth. */
function nestedValue(depth: number): fc.Arbitrary<unknown> {
  if (depth <= 0) {
    return fc.oneof(
      fc.string(),
      fc.integer(),
      fc.double({ noNaN: true, noDefaultInfinity: true }),
      fc.boolean(),
      fc.constant(null),
      fc.constant(undefined),
    )
  }
  return fc.oneof(
    { depthSize: 'small' },
    fc.record({
      a: nestedValue(depth - 1),
      b: nestedValue(depth - 1),
      extra: fc.option(nestedValue(depth - 1), { nil: undefined }),
    }),
    fc.array(nestedValue(depth - 1), { maxLength: 4 }),
    fc.string({ maxLength: 64 }),
    fc.integer(),
    fc.constant(null),
  )
}

const filterInput = fc.oneof(
  { depthSize: 'small' },
  nestedValue(4),
  fc.record({
    match: fc.constantFrom('all', 'any', 'bogus', '', 42, null),
    conditions: fc.array(
      fc.record({
        field: fc.oneof(
          fc.constantFrom('status', 'amount', 'dueDate', 'escrowEnabled', 'notAField', '', '__proto__'),
          fc.string({ maxLength: 40 }),
        ),
        operator: fc.oneof(
          fc.constantFrom('eq', 'neq', 'in', 'contains', 'isNull', 'bogus', ''),
          fc.string({ maxLength: 20 }),
        ),
        value: fc.oneof(
          fc.string({ maxLength: 300 }),
          fc.integer(),
          fc.boolean(),
          fc.array(fc.string(), { maxLength: 60 }),
          nestedValue(3),
          fc.constant(undefined),
        ),
      }),
      { maxLength: 30 }, // deliberately above MAX_FILTER_CONDITIONS (20)
    ),
    // unknown extra keys must be rejected by the strict schema
    unexpected: fc.option(fc.string(), { nil: undefined }),
  }),
  fc.string({ maxLength: 500 }),
  fc.constant(null),
  fc.constant(42),
  fc.array(fc.anything(), { maxLength: 10 }),
)

describe('parseInvoiceFilterDefinition fuzz', () => {
  it('never throws and always returns a typed result', () => {
    fc.assert(
      fc.property(filterInput, (input) => {
        let result: ReturnType<typeof parseInvoiceFilterDefinition>
        expect(() => {
          result = parseInvoiceFilterDefinition(input)
        }).not.toThrow()
        expect(result!).toHaveProperty('success')
        if (result!.success === false) {
          expect(Array.isArray(result!.errors)).toBe(true)
          expect(result!.errors.length).toBeGreaterThan(0)
          for (const e of result!.errors) expect(typeof e).toBe('string')
        } else {
          expect(result!.definition.conditions.length).toBeGreaterThan(0)
          expect(result!.definition.conditions.length).toBeLessThanOrEqual(20)
        }
      }),
      RUNS,
    )
  })

  it('stays bounded on pathological inputs (deep nesting, huge arrays, huge strings)', () => {
    const pathological = [
      // 12 levels of nesting inside `value`
      { match: 'all', conditions: [{ field: 'description', operator: 'eq', value: nestedSync(12) }] },
      // conditions array far beyond the cap
      {
        match: 'all',
        conditions: Array.from({ length: 5000 }, (_, i) => ({
          field: 'status',
          operator: 'eq',
          value: `s${i}`,
        })),
      },
      // giant string value
      { match: 'all', conditions: [{ field: 'description', operator: 'contains', value: 'x'.repeat(1_000_000) }] },
      // `in` list far beyond MAX_IN_VALUES
      { match: 'all', conditions: [{ field: 'status', operator: 'in', value: Array.from({ length: 100_000 }, () => 'paid') }] },
    ]

    for (const input of pathological) {
      const start = Date.now()
      const result = parseInvoiceFilterDefinition(input)
      expect(Date.now() - start).toBeLessThan(1000)
      expect(result).toHaveProperty('success')
    }
  })
})

function nestedSync(depth: number): unknown {
  let value: unknown = 'leaf'
  for (let i = 0; i < depth; i++) {
    value = { a: value, b: [value] }
  }
  return value
}

describe('analyzeQuery fuzz', () => {
  const queryArbitrary = fc.oneof(
    { depthSize: 'small' },
    fc.string({ maxLength: 2000 }),
    fc.constant('{'),
    fc.constant('}'),
    fc.constant('{{{'.repeat(50)),
    fc.constant('query { ' + 'a { '.repeat(200) + '}'.repeat(200) + ' }'),
    fc.constant('# comment\n'.repeat(100) + 'query { user { invoices { id } } }'),
    fc.constant('query { user { "' + '\\"'.repeat(500) + '" } }'),
    fc.array(fc.constantFrom('a', 'b', '{', '}', 'query', 'on', 'fragment'), {
      minLength: 0,
      maxLength: 200,
    }).map((parts) => parts.join(' ')),
  )

  it('never throws and always returns a well-formed analysis', () => {
    fc.assert(
      fc.property(queryArbitrary, (queryText) => {
        let result: ReturnType<typeof analyzeQuery>
        expect(() => {
          result = analyzeQuery(queryText)
        }).not.toThrow()
        expect(result!).toHaveProperty('depth')
        expect(result!).toHaveProperty('complexity')
        expect(result!).toHaveProperty('requestedFields')
        expect(result!.depth).toBeGreaterThanOrEqual(0)
        expect(result!.complexity).toBeGreaterThanOrEqual(1)
        expect(Array.isArray(result!.requestedFields)).toBe(true)
      }),
      RUNS,
    )
  })

  it('stays bounded on pathological inputs', () => {
    const pathological = [
      '{'.repeat(200_000),
      'a { '.repeat(50_000),
      '\\"'.repeat(500_000),
      'query { ' + 'x'.repeat(1_000_000) + ' }',
      '#'.repeat(1_000_000),
    ]
    for (const input of pathological) {
      const start = Date.now()
      const result = analyzeQuery(input)
      expect(Date.now() - start).toBeLessThan(2000)
      expect(result.depth).toBeGreaterThanOrEqual(0)
    }
  })

  it('handles deeply nested queries without unbounded depth growth beyond brace count', () => {
    const deep = 'query { ' + 'a { '.repeat(500) + 'id' + ' }'.repeat(500) + ' }'
    const result = analyzeQuery(deep)
    // Depth counts open braces; 500 nested fields => depth ~501, not unbounded.
    expect(result.depth).toBeLessThanOrEqual(502)
    expect(result.depth).toBeGreaterThan(400)
  })
})
