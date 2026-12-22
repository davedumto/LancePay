import { describe, it, expect } from 'vitest'
import fc from 'fast-check'
import { Decimal } from '@prisma/client/runtime/library'
import { parseMoney, parsePositiveMoney, roundMoney, MAX_MONEY_AMOUNT } from '@/lib/money'
import { calculateProration, billingPeriodStart } from '@/lib/proration'
import { combineRates, resolveRateChain, rangesOverlap, type ChainNode } from '@/lib/tax-rates'
import { convertAmount, effectiveRate } from '@/lib/fx-rates'

// Property-based tests for the money libraries. Fixed seed + bounded runs
// keep CI time in the low seconds while still covering rounding, proration,
// rate compounding and FX round-trip edge cases that example tests miss.

const RUNS = { numRuns: 200, seed: 0x5eed }

const cents = (max = 100_000_00) =>
  fc.integer({ min: 0, max }).map((c) => new Decimal(c).div(100))

const moneyString = () =>
  fc
    .integer({ min: 1, max: 99_999_999_99 })
    .map((centsValue) => {
      const whole = Math.floor(centsValue / 100)
      const frac = centsValue % 100
      return `${whole}.${frac.toString().padStart(2, '0')}`
    })

describe('lib/money properties', () => {
  it('roundMoney is idempotent and within half a cent of its input', () => {
    fc.assert(
      fc.property(cents(), (value) => {
        const rounded = roundMoney(value)
        expect(roundMoney(rounded).equals(rounded)).toBe(true)
        expect(value.minus(rounded).abs().lte(new Decimal('0.005'))).toBe(true)
      }),
      RUNS,
    )
  })

  it('parseMoney accepts every generated two-decimal string and round-trips it', () => {
    fc.assert(
      fc.property(moneyString(), (raw) => {
        const parsed = parsePositiveMoney(raw)
        expect(parsed).not.toBeNull()
        expect(parsed!.toString()).toBe(new Decimal(raw).toString())
        expect(parseMoney(raw)).not.toBeNull()
      }),
      RUNS,
    )
  })

  it('parseMoney rejects amounts above the DECIMAL(10,2) maximum', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1_000_000 }).map((extra) =>
          MAX_MONEY_AMOUNT.plus(extra).toString(),
        ),
        (raw) => {
          expect(parseMoney(raw)).toBeNull()
        },
      ),
      RUNS,
    )
  })

  it('parseMoney rejects three-decimal precision and non-numeric input', () => {
    fc.assert(
      fc.property(
        fc.tuple(fc.integer({ min: 1, max: 999 }), fc.integer({ min: 0, max: 999 })),
        ([whole, frac]) => {
          const raw = `${whole}.${frac.toString().padStart(3, '0')}`
          expect(parseMoney(raw)).toBeNull()
        },
      ),
      RUNS,
    )
    fc.assert(
      fc.property(fc.string(), (raw) => {
        // Arbitrary strings either parse to null or to a valid in-range amount.
        const parsed = parseMoney(raw)
        if (parsed !== null) {
          expect(parsed.gte(0)).toBe(true)
          expect(parsed.lte(MAX_MONEY_AMOUNT)).toBe(true)
        }
      }),
      { numRuns: 500, seed: 0x5eed },
    )
  })

  it('parseMoney sign handling respects allowNegative/allowZero', () => {
    const nonZeroCents = fc
      .integer({ min: 1, max: 100_000_00 })
      .map((c) => new Decimal(c).div(100))
    fc.assert(
      fc.property(nonZeroCents, (value) => {
        const neg = value.negated()
        expect(parseMoney(neg.toString())).toBeNull()
        expect(parseMoney(neg.toString(), { allowNegative: true })).not.toBeNull()
      }),
      { numRuns: 100, seed: 0x5eed },
    )
    expect(parseMoney('0')).toBeNull()
    expect(parseMoney('0', { allowZero: true })).not.toBeNull()
  })
})

describe('lib/proration properties', () => {
  const prorationInput = fc
    .tuple(
      cents(10_000_000), // currentAmount up to 100k
      cents(10_000_000), // newAmount
      fc.integer({ min: 1, max: 365 * 86_400_000 }), // periodMs
      fc.double({ min: 0, max: 1, noNaN: true }), // changeAt fraction of period
    )
    .map(([currentAmount, newAmount, periodMs, fraction]) => {
      const periodStart = new Date(Date.UTC(2026, 0, 1))
      const periodEnd = new Date(periodStart.getTime() + periodMs)
      const changeAt = new Date(periodStart.getTime() + Math.floor(periodMs * fraction))
      return { currentAmount, newAmount, periodStart, periodEnd, changeAt }
    })

  it('credit and charge are non-negative and netAmount reconciles exactly', () => {
    fc.assert(
      fc.property(prorationInput, (input) => {
        const result = calculateProration(input)
        expect(result.credit.gte(0)).toBe(true)
        expect(result.charge.gte(0)).toBe(true)
        expect(result.netAmount.equals(result.charge.minus(result.credit))).toBe(true)
        // Each part never exceeds the full-period price.
        expect(result.credit.lte(input.currentAmount)).toBe(true)
        expect(result.charge.lte(input.newAmount)).toBe(true)
      }),
      RUNS,
    )
  })

  it('direction matches the price comparison and netAmount sign', () => {
    fc.assert(
      fc.property(prorationInput, (input) => {
        const result = calculateProration(input)
        const cmp = input.newAmount.comparedTo(input.currentAmount)
        const expectedDirection = cmp > 0 ? 'upgrade' : cmp < 0 ? 'downgrade' : 'none'
        expect(result.direction).toBe(expectedDirection)
        if (cmp > 0) expect(result.netAmount.gte(0)).toBe(true)
        if (cmp < 0) expect(result.netAmount.lte(0)).toBe(true)
        if (cmp === 0) expect(result.netAmount.equals(0)).toBe(true)
      }),
      RUNS,
    )
  })

  it('a change at periodStart settles the whole period; at periodEnd settles nothing', () => {
    fc.assert(
      fc.property(cents(10_000_000), cents(10_000_000), (currentAmount, newAmount) => {
        const periodStart = new Date(Date.UTC(2026, 5, 1))
        const periodEnd = new Date(Date.UTC(2026, 6, 1))

        const atStart = calculateProration({
          currentAmount,
          newAmount,
          periodStart,
          periodEnd,
          changeAt: periodStart,
        })
        expect(atStart.credit.equals(currentAmount)).toBe(true)
        expect(atStart.charge.equals(newAmount)).toBe(true)

        const atEnd = calculateProration({
          currentAmount,
          newAmount,
          periodStart,
          periodEnd,
          changeAt: periodEnd,
        })
        expect(atEnd.credit.equals(0)).toBe(true)
        expect(atEnd.charge.equals(0)).toBe(true)
        expect(atEnd.netAmount.equals(0)).toBe(true)
      }),
      RUNS,
    )
  })

  it('proration is monotone in the change time: earlier change => larger settlement', () => {
    fc.assert(
      fc.property(
        fc.tuple(
          cents(1_000_000),
          cents(1_000_000),
          fc.integer({ min: 1, max: 30 * 86_400_000 }),
          fc.double({ min: 0.1, max: 0.9, noNaN: true }),
        ),
        ([currentAmount, newAmount, periodMs, fraction]) => {
          const periodStart = new Date(Date.UTC(2026, 0, 1))
          const periodEnd = new Date(periodStart.getTime() + periodMs)
          const earlier = new Date(periodStart.getTime() + Math.floor(periodMs * fraction))
          const later = new Date(periodStart.getTime() + Math.floor(periodMs * Math.min(fraction + 0.2, 0.99)))

          const before = calculateProration({ currentAmount, newAmount, periodStart, periodEnd, changeAt: earlier })
          const after = calculateProration({ currentAmount, newAmount, periodStart, periodEnd, changeAt: later })

          // |netAmount| shrinks as the change moves later into the period.
          expect(before.netAmount.abs().gte(after.netAmount.abs())).toBe(true)
        },
      ),
      RUNS,
    )
  })

  it('billingPeriodStart stays within one interval of periodEnd', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 60 }),
        fc.constantFrom('daily', 'weekly', 'monthly', 'yearly'),
        (interval, frequency) => {
          const periodEnd = new Date(Date.UTC(2026, 5, 15, 12, 30))
          const start = billingPeriodStart(periodEnd, frequency, interval)
          expect(start.getTime()).toBeLessThan(periodEnd.getTime())
          // Round-trip: the period start is at most `interval` units before end.
          const maxMs =
            frequency === 'daily'
              ? interval * 86_400_000
              : frequency === 'weekly'
                ? interval * 7 * 86_400_000
                : frequency === 'monthly'
                  ? interval * 32 * 86_400_000
                  : interval * 12 * 32 * 86_400_000
          expect(periodEnd.getTime() - start.getTime()).toBeLessThanOrEqual(maxMs)
        },
      ),
      RUNS,
    )
  })
})

describe('lib/tax-rates properties', () => {
  const rateComponent = fc
    .double({ min: 0, max: 0.5, noNaN: true })
    .map((rate) => ({ id: 'r', name: 'r', rate }))

  it('combineRates of an empty list is zero', () => {
    expect(combineRates([])).toBe(0)
  })

  it('combined rate is at least the sum of non-negative components', () => {
    fc.assert(
      fc.property(fc.array(rateComponent, { minLength: 1, maxLength: 8 }), (components) => {
        const combined = combineRates(components)
        const sum = components.reduce((acc, c) => acc + c.rate, 0)
        // (1+a)(1+b)-1 = a+b+ab >= a+b for non-negative rates
        expect(combined).toBeGreaterThanOrEqual(sum - 1e-12)
      }),
      RUNS,
    )
  })

  it('combineRates is monotone: appending a non-negative rate never shrinks it', () => {
    fc.assert(
      fc.property(
        fc.array(rateComponent, { minLength: 0, maxLength: 6 }),
        fc.double({ min: 0, max: 0.5, noNaN: true }),
        (components, extra) => {
          const before = combineRates(components)
          const after = combineRates([...components, { id: 'x', name: 'x', rate: extra }])
          expect(after).toBeGreaterThanOrEqual(before - 1e-12)
        },
      ),
      RUNS,
    )
  })

  it('resolveRateChain returns root-first order for acyclic chains', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 10 }), (depth) => {
        const nodesById = new Map<string, ChainNode>()
        for (let i = 0; i < depth; i++) {
          nodesById.set(`r${i}`, {
            id: `r${i}`,
            name: `rate ${i}`,
            rate: 0.01 * (i + 1),
            parentRateId: i === depth - 1 ? null : `r${i + 1}`,
          })
        }
        const chain = resolveRateChain('r0', nodesById)
        expect(chain).toHaveLength(depth)
        // Leaf is r0, root parent is last.
        expect(chain[0].id).toBe(`r${depth - 1}`)
        expect(chain[chain.length - 1].id).toBe('r0')
      }),
      RUNS,
    )
  })

  it('resolveRateChain throws a typed error on cycles and missing nodes', () => {
    fc.assert(
      fc.property(fc.integer({ min: 2, max: 8 }), (size) => {
        // Cycle: every node points at the next, last points back at first.
        const cyclic = new Map<string, ChainNode>()
        for (let i = 0; i < size; i++) {
          cyclic.set(`c${i}`, {
            id: `c${i}`,
            name: 'c',
            rate: 0.1,
            parentRateId: `c${(i + 1) % size}`,
          })
        }
        expect(() => resolveRateChain('c0', cyclic)).toThrow(/Cyclic tax rate/)

        // Missing parent.
        const broken = new Map<string, ChainNode>([
          ['a', { id: 'a', name: 'a', rate: 0.1, parentRateId: 'ghost' }],
        ])
        expect(() => resolveRateChain('a', broken)).toThrow(/Missing tax rate/)
      }),
      { numRuns: 50, seed: 0x5eed },
    )
  })

  it('rangesOverlap is symmetric and reflexive', () => {
    fc.assert(
      fc.property(
        fc.tuple(
          fc.integer(),
          fc.option(fc.integer(), { nil: undefined }),
          fc.integer(),
          fc.option(fc.integer(), { nil: undefined }),
        ),
        ([aFromMs, aToMs, bFromMs, bToMs]) => {
          const aFrom = new Date(aFromMs)
          const bFrom = new Date(bFromMs)
          const aTo = aToMs === undefined ? null : new Date(aToMs)
          const bTo = bToMs === undefined ? null : new Date(bToMs)
          const ab = rangesOverlap(aFrom, aTo, bFrom, bTo)
          const ba = rangesOverlap(bFrom, bTo, aFrom, aTo)
          expect(ab).toBe(ba)
          expect(rangesOverlap(aFrom, aTo, aFrom, aTo)).toBe(
            aTo === null || aFrom.getTime() < aTo.getTime(),
          )
        },
      ),
      RUNS,
    )
  })
})

describe('lib/fx-rates properties', () => {
  const snapshot = (rate: Decimal) =>
    ({ rate }) as unknown as Parameters<typeof convertAmount>[1]['snapshot']

  it('convert → inverse-convert round-trips within rounding tolerance', () => {
    fc.assert(
      fc.property(
        cents(10_000_000_00), // amount up to 10M
        fc.double({ min: 0.0001, max: 100_000, noNaN: true }), // rate
        (amount, rateValue) => {
          const rate = new Decimal(rateValue.toPrecision(8))
          const direct = convertAmount(amount, { snapshot: snapshot(rate), inverted: false })
          const back = convertAmount(direct, { snapshot: snapshot(rate), inverted: true })
          // Two cent-roundings plus Decimal division error stay well under a cent
          // for sane amounts; allow a small absolute tolerance.
          expect(back.minus(amount).abs().lte(new Decimal('0.02'))).toBe(true)
        },
      ),
      RUNS,
    )
  })

  it('effectiveRate returns the snapshot rate or its reciprocal when inverted', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0.0001, max: 10_000, noNaN: true }),
        (rateValue) => {
          const rate = new Decimal(rateValue.toPrecision(8))
          expect(
            effectiveRate({ snapshot: snapshot(rate), inverted: false }).equals(rate),
          ).toBe(true)
          const inverted = effectiveRate({ snapshot: snapshot(rate), inverted: true })
          expect(inverted.mul(rate).abs().minus(1).abs().lt(1e-8)).toBe(true)
        },
      ),
      RUNS,
    )
  })

  it('convertAmount is monotone non-decreasing in the amount', () => {
    fc.assert(
      fc.property(
        cents(1_000_000),
        cents(1_000_000),
        fc.double({ min: 0.01, max: 100, noNaN: true }),
        (a, b, rateValue) => {
          const rate = new Decimal(rateValue.toPrecision(8))
          const resolved = { snapshot: snapshot(rate), inverted: false }
          const lo = convertAmount(Decimal.min(a, b), resolved)
          const hi = convertAmount(Decimal.max(a, b), resolved)
          expect(lo.lte(hi)).toBe(true)
        },
      ),
      RUNS,
    )
  })

  it('convertAmount with no snapshot returns the amount rounded to cents', () => {
    fc.assert(
      fc.property(fc.double({ min: -1_000_000, max: 1_000_000, noNaN: true }), (raw) => {
        const amount = new Decimal(raw.toPrecision(10))
        const result = convertAmount(amount, { snapshot: null, inverted: false })
        expect(result.equals(roundMoney(amount))).toBe(true)
      }),
      RUNS,
    )
  })
})
