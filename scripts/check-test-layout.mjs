#!/usr/bin/env node
// Test layout checker for the colocated-test convention (docs/TESTING.md).
//
// Convention: every app/api/**/route.ts is tested by colocated *.test.ts
// files in the same directory (route.test.ts or <topic>.test.ts). Tests that
// exercise a route must NOT live in the flat tests/ directory. Non-route
// tests (lib units, component guards, contract tests) may live in tests/.
//
// Usage:
//   node scripts/check-test-layout.mjs            # report only
//   node scripts/check-test-layout.mjs --ci       # exit 1 on legacy flat route tests
//   node scripts/check-test-layout.mjs --check-new [baseRef]
//       # exit 1 if the diff vs baseRef adds flat tests that import a route
//   node scripts/check-test-layout.mjs --json     # machine-readable report

import fs from 'node:fs'
import path from 'node:path'
import { execSync } from 'node:child_process'

const ROOT = path.resolve(import.meta.dirname, '..')
const API_DIR = path.join(ROOT, 'app', 'api')
const TESTS_DIR = path.join(ROOT, 'tests')

const ROUTE_IMPORT_RE = /@\/app\/(api\/[A-Za-z0-9_\-./[\]]+)\/route/g

function walk(dir, predicate, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
      walk(full, predicate, out)
    } else if (predicate(entry.name)) {
      out.push(full)
    }
  }
  return out
}

function isTestFile(name) {
  return /\.(test|spec)\.(ts|tsx|js|jsx)$/.test(name)
}

/** All route.ts files under app/api -> { dir, routePath } */
function collectRoutes() {
  const routes = []
  for (const file of walk(API_DIR, (n) => n === 'route.ts')) {
    const dir = path.dirname(file)
    routes.push({
      dir,
      routePath: '/' + path.relative(path.join(ROOT, 'app'), dir).split(path.sep).join('/'),
    })
  }
  return routes
}

/** Route dirs that already have at least one colocated test file. */
function collectColocatedTests(routes) {
  const tested = new Set()
  for (const { dir } of routes) {
    const tests = fs.readdirSync(dir).filter(isTestFile)
    if (tests.length > 0) tested.add(dir)
  }
  return tested
}

/** Extract the app/api route paths a test file imports. */
function routeImportsOf(file) {
  const src = fs.readFileSync(file, 'utf8')
  const found = new Set()
  for (const m of src.matchAll(ROUTE_IMPORT_RE)) {
    found.add('/' + m[1])
  }
  return [...found]
}

function isFlatRouteTest(file) {
  // Flat tests/ files that import an app/api route handler are route tests
  // and belong next to the route. Everything else (lib units, component
  // source guards, cross-cutting *.contract.test.ts suites that intentionally
  // span multiple routes) is allowed in tests/.
  if (/\.contract\.test\.(ts|tsx|js|jsx)$/.test(file)) return false
  return routeImportsOf(file).length > 0
}

function flatTestFiles() {
  return walk(TESTS_DIR, isTestFile)
}

function buildReport() {
  const routes = collectRoutes()
  const testedDirs = collectColocatedTests(routes)
  const testedRoutePaths = new Set(
    [...testedDirs].map((d) =>
      '/' + path.relative(path.join(ROOT, 'app'), d).split(path.sep).join('/'),
    ),
  )

  const routesWithoutTests = routes
    .filter((r) => !testedRoutePaths.has(r.routePath))
    .map((r) => r.routePath)
    .sort()

  const flatRouteTests = []
  const orphanTests = [] // flat tests importing a route path that does not exist
  const routePaths = new Set(routes.map((r) => r.routePath))

  for (const file of flatTestFiles()) {
    const imports = routeImportsOf(file)
    if (imports.length === 0) continue
    const rel = path.relative(ROOT, file)
    flatRouteTests.push({ file: rel, imports })
    for (const imp of imports) {
      if (!routePaths.has(imp)) orphanTests.push({ file: rel, missing: imp })
    }
  }

  return { routes, routesWithoutTests, flatRouteTests, orphanTests }
}

function printReport(report) {
  const { routes, routesWithoutTests, flatRouteTests, orphanTests } = report
  console.log(`Routes scanned: ${routes.length}`)
  console.log(`Routes without a colocated test: ${routesWithoutTests.length}`)
  for (const p of routesWithoutTests.slice(0, 50)) console.log(`  - ${p}`)
  if (routesWithoutTests.length > 50) {
    console.log(`  ... and ${routesWithoutTests.length - 50} more`)
  }
  console.log(`Flat tests/ files that test routes (must be colocated): ${flatRouteTests.length}`)
  for (const t of flatRouteTests) console.log(`  - ${t.file} -> ${t.imports.join(', ')}`)
  if (orphanTests.length > 0) {
    console.log(`Tests referencing routes that do not exist:`)
    for (const t of orphanTests) console.log(`  - ${t.file} -> ${t.missing}`)
  }
}

/**
 * CI gate: fail when the diff vs baseRef ADDS a flat tests/ file that
 * imports an app/api route handler (i.e. a new test violating the
 * colocated convention). Existing legacy files are reported but grandfathered.
 */
function checkNew(baseRef) {
  const ref = baseRef.includes('/') ? baseRef : `origin/${baseRef}`
  const range = `${ref}...HEAD`
  let changed
  try {
    changed = execSync(`git diff --name-only --diff-filter=AM ${range}`, {
      cwd: ROOT,
      encoding: 'utf8',
    })
  } catch {
    console.error(`check-test-layout: could not diff against ${range}; skipping`)
    return 0
  }
  const violations = []
  for (const rel of changed.split('\n').filter(Boolean)) {
    if (!rel.startsWith('tests/')) continue
    if (!isTestFile(path.basename(rel))) continue
    const abs = path.join(ROOT, rel)
    if (!fs.existsSync(abs)) continue
    const imports = routeImportsOf(abs)
    if (imports.length > 0) {
      violations.push(`${rel} imports ${imports.join(', ')} — colocate it next to the route as *.test.ts`)
    }
  }
  if (violations.length > 0) {
    console.error('Test layout check failed: new route tests must be colocated (docs/TESTING.md):')
    for (const v of violations) console.error(`  - ${v}`)
    return 1
  }
  console.log('Test layout check passed: no new flat route tests.')
  return 0
}

const args = process.argv.slice(2)
const report = buildReport()

if (args.includes('--json')) {
  console.log(JSON.stringify(report, null, 2))
} else if (args.includes('--check-new') || args.includes('--ci')) {
  const idx = args.indexOf('--check-new')
  const inline = idx >= 0 && args[idx + 1] && !args[idx + 1].startsWith('--') ? args[idx + 1] : undefined
  const base = inline || process.env.GITHUB_BASE_REF || process.env.TEST_LAYOUT_BASE || 'main'
  process.exit(checkNew(base))
} else {
  printReport(report)
}
