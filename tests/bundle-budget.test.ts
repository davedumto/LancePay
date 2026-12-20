import { describe, it, expect } from 'vitest'
import {
  parseBuildOutput,
  evaluateBudgets,
  markdownSummary,
} from '../scripts/check-bundle-budget.mjs'

const SAMPLE_BUILD_OUTPUT = `
  Creating an optimized production build ...
Route (app)                                 Size     First Load JS
┌ ○ /                                    12.3 kB         145 kB
├ ○ /_not-found                            123 B         102 kB
├ ○ /api-docs                            210.4 kB        1200 kB
├ ƒ /api/health                            456 B         98.2 kB
├ ○ /dashboard                           88.1 kB         540 kB
└ ○ /pay/[invoiceId]                    1.2 kB          1.4 MB
`

describe('parseBuildOutput', () => {
  it('extracts per-route First Load JS (last size column)', () => {
    const rows = parseBuildOutput(SAMPLE_BUILD_OUTPUT)
    const byRoute = Object.fromEntries(rows.map((r) => [r.route, r.firstLoadKb]))
    expect(byRoute['/']).toBe(145)
    expect(byRoute['/_not-found']).toBe(102)
    expect(byRoute['/api-docs']).toBe(1200)
    expect(byRoute['/api/health']).toBe(98.2)
    expect(byRoute['/dashboard']).toBe(540)
    expect(byRoute['/pay/[invoiceId]']).toBe(1433.6) // 1.4 MB -> kB
  })

  it('ignores header and non-route lines', () => {
    const rows = parseBuildOutput(SAMPLE_BUILD_OUTPUT)
    expect(rows.find((r) => r.route === 'Route')).toBeUndefined()
    expect(rows.find((r) => r.route === 'Creating')).toBeUndefined()
  })
})

describe('evaluateBudgets', () => {
  const budget = {
    defaultBudgetKb: 500,
    routes: { '/api-docs': 1500, '/dashboard': 600 },
  }

  it('passes when every route is within budget', () => {
    const measured = [
      { route: '/', firstLoadKb: 145 },
      { route: '/api-docs', firstLoadKb: 1200 },
      { route: '/dashboard', firstLoadKb: 540 },
    ]
    const { violations } = evaluateBudgets(measured, budget)
    expect(violations).toEqual([])
  })

  it('flags routes exceeding their configured budget', () => {
    const measured = [
      { route: '/', firstLoadKb: 900 }, // over default 500
      { route: '/api-docs', firstLoadKb: 1600 }, // over 1500
      { route: '/dashboard', firstLoadKb: 540 }, // within 600
    ]
    const { violations } = evaluateBudgets(measured, budget)
    expect(violations).toEqual([
      { route: '/', firstLoadKb: 900, budgetKb: 500 },
      { route: '/api-docs', firstLoadKb: 1600, budgetKb: 1500 },
    ])
  })
})

describe('markdownSummary', () => {
  it('renders a sortable table with over-budget markers', () => {
    const md = markdownSummary([
      { route: '/', firstLoadKb: 100, budgetKb: 500, over: false },
      { route: '/api-docs', firstLoadKb: 1600, budgetKb: 1500, over: true },
    ])
    expect(md).toContain('Bundle size report')
    expect(md).toContain('`/api-docs`')
    expect(md).toContain('over')
  })
})
