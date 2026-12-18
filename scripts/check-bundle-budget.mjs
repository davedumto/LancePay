#!/usr/bin/env node
// Bundle size budget checker (#2105).
//
// Parses `next build` output (the route table's "First Load JS" column) and
// fails when any route exceeds the budget in bundle-budget.json. Run in CI
// after the build; locally:
//
//   npm run build 2>&1 | tee .next-build.log
//   node scripts/check-bundle-budget.mjs .next-build.log
//
// Options:
//   --budget <file>     budget config (default: bundle-budget.json)
//   --report            print a markdown summary for PR comments
//   --update-baseline   rewrite bundle-budget.json routes from measured sizes
//                       (use only with justification — see docs/BUNDLE_BUDGET.md)

import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..')

/**
 * Extracts { route, firstLoadKb } rows from `next build` output.
 * Handles the app-router table where each line ends with one or more
 * "<n> kB" / "<n> MB" size columns; the LAST size column is First Load JS.
 */
export function parseBuildOutput(output) {
  const byRoute = new Map()
  for (const line of output.split('\n')) {
    // Find the first whitespace-delimited token that is a route path.
    const tokens = line.trim().split(/\s+/)
    const routeIdx = tokens.findIndex((t) => t.startsWith('/') && !/kB|MB|B$/.test(t))
    if (routeIdx === -1) continue
    const route = tokens[routeIdx]
    const rest = tokens.slice(routeIdx + 1).join(' ')
    const sizes = [...rest.matchAll(/([\d.]+)\s*(kB|MB|B)\b/g)]
    if (sizes.length === 0) continue
    const last = sizes[sizes.length - 1]
    const value = parseFloat(last[1])
    const unit = last[2]
    const kb = unit === 'MB' ? value * 1024 : unit === 'B' ? value / 1024 : value
    const rounded = Math.round(kb * 10) / 10
    // A route can appear twice (app + pages tables); keep the largest.
    if (!byRoute.has(route) || byRoute.get(route) < rounded) {
      byRoute.set(route, rounded)
    }
  }
  return [...byRoute.entries()].map(([route, firstLoadKb]) => ({ route, firstLoadKb }))
}

export function loadBudgetConfig(file = path.join(ROOT, 'bundle-budget.json')) {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  const routes = {}
  for (const [k, v] of Object.entries(raw.routes ?? {})) {
    if (!k.startsWith('_')) routes[k] = v
  }
  return {
    defaultBudgetKb: raw.defaultBudgetKb ?? 500,
    routes,
  }
}

/**
 * Compares measured sizes against budgets. Returns
 * { violations, rows } where rows carries budget/actual per route.
 */
export function evaluateBudgets(measured, budget) {
  const violations = []
  const rows = measured.map(({ route, firstLoadKb }) => {
    const budgetKb = budget.routes[route] ?? budget.defaultBudgetKb
    const over = firstLoadKb > budgetKb
    if (over) {
      violations.push({ route, firstLoadKb, budgetKb })
    }
    return { route, firstLoadKb, budgetKb, over }
  })
  return { violations, rows }
}

export function markdownSummary(rows) {
  const sorted = [...rows].sort((a, b) => b.firstLoadKb - a.firstLoadKb)
  const lines = [
    '### Bundle size report (First Load JS)',
    '',
    '| Route | First Load JS | Budget | Status |',
    '| --- | ---: | ---: | --- |',
    ...sorted.map(
      (r) =>
        `| \`${r.route}\` | ${r.firstLoadKb} kB | ${r.budgetKb} kB | ${r.over ? '❌ over' : '✅'} |`,
    ),
  ]
  return lines.join('\n')
}

function main() {
  const args = process.argv.slice(2)
  const budgetIdx = args.indexOf('--budget')
  const budgetFile = budgetIdx >= 0 ? args[budgetIdx + 1] : undefined
  const positional = []
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--budget') {
      i++ // skip the budget file value
    } else if (!args[i].startsWith('--')) {
      positional.push(args[i])
    }
  }
  const inputFile = positional[0]

  let output = ''
  if (inputFile && fs.existsSync(inputFile)) {
    output = fs.readFileSync(inputFile, 'utf8')
  } else if (!process.stdin.isTTY) {
    output = fs.readFileSync(0, 'utf8')
  } else {
    console.error('check-bundle-budget: provide a build log file or pipe `next build` output')
    process.exit(2)
  }

  const measured = parseBuildOutput(output)
  if (measured.length === 0) {
    console.error('check-bundle-budget: no route sizes found in build output')
    process.exit(2)
  }

  const budget = loadBudgetConfig(budgetFile)
  const { violations, rows } = evaluateBudgets(measured, budget)

  if (args.includes('--report')) {
    console.log(markdownSummary(rows))
    return
  }

  if (args.includes('--update-baseline')) {
    const baseline = {
      _comment:
        'First Load JS budgets in kB per route, checked by scripts/check-bundle-budget.mjs against `next build` output in CI. Raise a budget only with written justification in the PR — see docs/BUNDLE_BUDGET.md.',
      defaultBudgetKb: budget.defaultBudgetKb,
      routes: Object.fromEntries(rows.map((r) => [r.route, Math.ceil(r.firstLoadKb * 1.1)])),
    }
    fs.writeFileSync(
      budgetFile ?? path.join(ROOT, 'bundle-budget.json'),
      JSON.stringify(baseline, null, 2) + '\n',
    )
    console.log(`Baseline written for ${rows.length} routes.`)
    return
  }

  if (violations.length > 0) {
    console.error('Bundle budget exceeded:')
    for (const v of violations) {
      console.error(
        `  ${v.route}: ${v.firstLoadKb} kB > ${v.budgetKb} kB budget`,
      )
    }
    console.error(
      'Raise the budget in bundle-budget.json only with justification — see docs/BUNDLE_BUDGET.md',
    )
    process.exit(1)
  }

  console.log(`Bundle budget OK: ${rows.length} routes within budget.`)
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main()
}
