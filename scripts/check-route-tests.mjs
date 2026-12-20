#!/usr/bin/env node
// Fails when a change adds an API route handler (app/api/**/route.ts(x))
// without a colocated test file.
//
// A route is covered when its directory contains at least one *.test.ts(x)
// file, or when the route file itself carries an exemption marker:
//
//   // route-test-exempt: <reason>
//
// Usage:
//   node scripts/check-route-tests.mjs --base origin/main   # diff against base
//   node scripts/check-route-tests.mjs --files a.ts b.ts    # explicit file list
//   node scripts/check-route-tests.mjs --stdin              # newline-separated

import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const ROUTE_RE = /^app\/api\/.*\/route\.tsx?$/
const EXEMPT_RE = /route-test-exempt\s*:\s*(\S[\s\S]*)$/m

export function isRouteFile(path) {
  return ROUTE_RE.test(path)
}

export function hasExemption(routePath, rootDir = process.cwd()) {
  try {
    const text = readFileSync(join(rootDir, routePath), 'utf8')
    const match = text.match(EXEMPT_RE)
    return match ? match[1].trim() : null
  } catch {
    return null
  }
}

export function colocatedTestExists(routePath, rootDir = process.cwd()) {
  const dir = join(rootDir, dirname(routePath))
  if (!existsSync(dir)) return false
  return readdirSync(dir).some((f) => /\.test\.tsx?$/.test(f))
}

export function checkAddedRoutes(addedFiles, rootDir = process.cwd()) {
  const missing = []
  for (const file of addedFiles) {
    if (!isRouteFile(file)) continue
    const exemption = hasExemption(file, rootDir)
    if (exemption) continue
    if (!colocatedTestExists(file, rootDir)) {
      missing.push(file)
    }
  }
  return missing
}

export function addedFilesFromGit(base) {
  const out = execFileSync(
    'git',
    ['diff', '--name-only', '--diff-filter=A', `${base}...HEAD`],
    { encoding: 'utf8' },
  )
  return out.split('\n').map((l) => l.trim()).filter(Boolean)
}

function main() {
  const args = process.argv.slice(2)
  let files = []
  const baseIdx = args.indexOf('--base')
  if (baseIdx !== -1) {
    files = addedFilesFromGit(args[baseIdx + 1])
  } else if (args.includes('--stdin')) {
    files = readFileSync(0, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean)
  } else {
    const filesIdx = args.indexOf('--files')
    if (filesIdx === -1) {
      console.error('Usage: check-route-tests.mjs --base <ref> | --files <paths...> | --stdin')
      process.exit(2)
    }
    files = args.slice(filesIdx + 1)
  }

  const missing = checkAddedRoutes(files)
  const routes = files.filter(isRouteFile)

  if (missing.length === 0) {
    console.log(
      `Route test check passed: ${routes.length} added route(s), all covered.`,
    )
    process.exit(0)
  }

  console.error('New route handlers without a colocated test file:\n')
  for (const f of missing) console.error(`  ${f}`)
  console.error(
    '\nAdd a *.test.ts(x) next to the route, or add a `// route-test-exempt: <reason>` comment.',
  )
  process.exit(1)
}

const isMain = process.argv[1] && import.meta.url === `file://${process.argv[1]}`
if (isMain) {
  main()
}
