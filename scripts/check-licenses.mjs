#!/usr/bin/env node
// License policy check: reads package-lock.json and fails when a dependency
// carries a disallowed SPDX license. Exceptions go in
// scripts/license-allowlist.json with a documented reason.
//
// Usage:
//   node scripts/check-licenses.mjs [--lockfile <path>] [--json]

import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_ALLOWLIST = join(ROOT, 'scripts', 'license-allowlist.json')

// SPDX families that are copyleft or otherwise incompatible with
// proprietary distribution. Matching is prefix-based for versioned ids.
export const DISALLOWED_LICENSE_PREFIXES = [
  'GPL-',
  'GPL',
  'AGPL-',
  'AGPL',
  'LGPL-',
  'LGPL',
  'SSPL',
  'Commons-Clause',
]

export const DISALLOWED_LICENSE_EXACT = new Set([
  'CC-BY-NC',
  'CC-BY-NC-SA',
  'CC-BY-NC-ND',
  'UNLICENSED',
  'SEE LICENSE IN',
])

export function isLicenseAllowed(license) {
  if (!license) return true // missing license field: nothing to enforce
  const normalized = license.trim()
  if (DISALLOWED_LICENSE_EXACT.has(normalized)) return false
  return !DISALLOWED_LICENSE_PREFIXES.some((p) => normalized.startsWith(p))
}

export function loadAllowlist(path = DEFAULT_ALLOWLIST) {
  try {
    const entries = JSON.parse(readFileSync(path, 'utf8'))
    return entries.map((e) => ({ package: e.package, reason: e.reason }))
  } catch {
    return []
  }
}

export function isAllowlisted(name, allowlist) {
  return allowlist.some(
    (e) => e.package === name || (e.package.endsWith('*') && name.startsWith(e.package.slice(0, -1))),
  )
}

export function checkLockfile(lockfilePath, allowlistPath = DEFAULT_ALLOWLIST) {
  const lock = JSON.parse(readFileSync(lockfilePath, 'utf8'))
  const allowlist = loadAllowlist(allowlistPath)
  const violations = []
  const packages = lock.packages ?? {}
  for (const [pkgPath, info] of Object.entries(packages)) {
    if (!pkgPath || !info.license) continue
    const name = pkgPath.replace(/^node_modules\//, '').replace(/.*node_modules\//, '')
    if (isLicenseAllowed(info.license)) continue
    if (isAllowlisted(name, allowlist)) continue
    violations.push({ package: name, license: info.license, path: pkgPath })
  }
  return { violations, allowlistSize: allowlist.length }
}

const isMain = process.argv[1] && import.meta.url === `file://${process.argv[1]}`
if (isMain) {
  const args = process.argv.slice(2)
  const lfIdx = args.indexOf('--lockfile')
  const lockfile = lfIdx !== -1 ? args[lfIdx + 1] : join(ROOT, 'package-lock.json')
  const { violations } = checkLockfile(lockfile)
  if (args.includes('--json')) {
    console.log(JSON.stringify(violations, null, 2))
  } else if (violations.length) {
    console.error('Disallowed dependency licenses found:\n')
    for (const v of violations) console.error(`  ${v.package}  (${v.license})`)
    console.error(
      '\nAdd an entry to scripts/license-allowlist.json with a reason, or replace the dependency.',
    )
  } else {
    console.log('License check passed: no disallowed licenses.')
  }
  process.exit(violations.length ? 1 : 0)
}
