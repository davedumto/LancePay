#!/usr/bin/env node
// Unused dependency report: scans source files for bare import specifiers and
// reports package.json dependencies that are never imported. Deps used only
// by tests still count as used (tests exercise real code paths).
//
// Usage:
//   node scripts/check-unused-deps.mjs [--json] [--root <dir>]

import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const SCAN_DIRS = ['app', 'lib', 'scripts', 'tests', 'components', 'prisma', 'contracts']
const ROOT_CONFIG_RE = /^(next\.config\.|.*\.config\.|instrumentation\.|middleware\.|postcss|tailwind|vitest|eslint)/
const SOURCE_RE = /\.(ts|tsx|js|jsx|mjs|cjs)$/
const IMPORT_RE =
  /(?:import|export)[^'"]*from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]|require\(\s*['"]([^'"]+)['"]|import\s+['"]([^'"]+)['"]/g

const BUILTIN_OR_RELATIVE = /^(node:|\.|\/|@\/|#)/

export function packageName(specifier) {
  if (BUILTIN_OR_RELATIVE.test(specifier)) return null
  const parts = specifier.split('/')
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]
}

export function* walk(dir) {
  if (!existsSync(dir)) return
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry.startsWith('.')) continue
    const p = join(dir, entry)
    if (statSync(p).isDirectory()) yield* walk(p)
    else if (SOURCE_RE.test(entry)) yield p
  }
}

export function collectImports(rootDir, dirs = SCAN_DIRS) {
  const used = new Set()
  const scanFile = (file) => {
    const text = readFileSync(file, 'utf8')
    for (const m of text.matchAll(IMPORT_RE)) {
      const spec = m[1] ?? m[2] ?? m[3] ?? m[4]
      const name = spec && packageName(spec)
      if (name) used.add(name)
    }
  }
  for (const d of dirs) {
    for (const file of walk(join(rootDir, d))) scanFile(file)
  }
  // Root-level config files reference plugins (tailwind, postcss, swagger…).
  for (const entry of readdirSync(rootDir)) {
    if (ROOT_CONFIG_RE.test(entry) && SOURCE_RE.test(entry)) {
      scanFile(join(rootDir, entry))
    }
  }
  return used
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function findUnusedDeps(rootDir) {
  const pkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8'))
  const deps = { ...pkg.dependencies, ...pkg.devDependencies }
  const used = collectImports(rootDir)
  // Binaries invoked through npm scripts (cross-env, prisma, …) count as used.
  const scriptText = JSON.stringify(pkg.scripts ?? {})
  const unused = []
  for (const name of Object.keys(deps)) {
    if (used.has(name)) continue
    if (new RegExp(`(^|[^\\w@/-])${escapeRegExp(name)}(\\s|$)`).test(scriptText)) continue
    unused.push(name)
  }
  return { unused: unused.sort(), usedCount: used.size, depCount: Object.keys(deps).length }
}

const isMain = process.argv[1] && import.meta.url === `file://${process.argv[1]}`
if (isMain) {
  const args = process.argv.slice(2)
  const rootIdx = args.indexOf('--root')
  const rootDir = rootIdx !== -1 ? args[rootIdx + 1] : process.cwd()
  const { unused, usedCount, depCount } = findUnusedDeps(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(unused, null, 2))
  } else {
    console.log(`${usedCount} packages imported; ${depCount} declared.`)
    if (unused.length) {
      console.log('\nPossibly unused dependencies:')
      for (const u of unused) console.log(`  ${u}`)
      console.log('\nVerify each is truly unused (dynamic imports, plugins, binaries) before removing.')
    } else {
      console.log('No unused dependencies detected.')
    }
  }
  // Report-only: exits 0 so CI can track trends without blocking on
  // false positives from tooling plugins.
  process.exit(0)
}
