import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  isLicenseAllowed,
  checkLockfile,
} from '../scripts/check-licenses.mjs'
import {
  packageName,
  findUnusedDeps,
} from '../scripts/check-unused-deps.mjs'

// Fixture-based tests for the dependency review scripts.

let root: string
let allowlistPath: string

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'dep-review-'))
  allowlistPath = join(root, 'allowlist.json')
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('isLicenseAllowed', () => {
  it('allows permissive licenses', () => {
    for (const l of ['MIT', 'Apache-2.0', 'BSD-3-Clause', 'ISC', '0BSD', 'Python-2.0']) {
      expect(isLicenseAllowed(l), l).toBe(true)
    }
  })

  it('rejects copyleft and restricted licenses', () => {
    for (const l of [
      'GPL-3.0-only',
      'GPL-2.0',
      'AGPL-3.0-only',
      'LGPL-3.0-or-later',
      'SSPL-1.0',
      'CC-BY-NC-4.0',
      'UNLICENSED',
    ]) {
      expect(isLicenseAllowed(l), l).toBe(false)
    }
  })

  it('treats missing license as allowed', () => {
    expect(isLicenseAllowed(undefined)).toBe(true)
    expect(isLicenseAllowed('')).toBe(true)
  })
})

describe('checkLockfile', () => {
  function writeLock(packages: Record<string, { license?: string }>) {
    const lockPath = join(root, `lock-${Math.random()}.json`)
    writeFileSync(lockPath, JSON.stringify({ packages }))
    return lockPath
  }

  it('flags disallowed licenses and honours the allowlist', () => {
    writeFileSync(
      allowlistPath,
      JSON.stringify([{ package: 'allowed-gpl', reason: 'test fixture' }]),
    )
    const lock = writeLock({
      '': { license: 'MIT' },
      'node_modules/good': { license: 'MIT' },
      'node_modules/bad': { license: 'GPL-3.0-only' },
      'node_modules/allowed-gpl': { license: 'GPL-3.0-only' },
      'node_modules/nested/node_modules/bad2': { license: 'AGPL-3.0' },
    })
    const { violations } = checkLockfile(lock, allowlistPath)
    expect(violations.map((v) => v.package).sort()).toEqual(['bad', 'bad2'])
  })

  it('supports wildcard allowlist entries', () => {
    writeFileSync(
      allowlistPath,
      JSON.stringify([{ package: '@img/*', reason: 'wildcard fixture' }]),
    )
    const lock = writeLock({
      'node_modules/@img/sharp-libvips-linux-x64': { license: 'LGPL-3.0-or-later' },
      'node_modules/@img/other': { license: 'MIT' },
    })
    const { violations } = checkLockfile(lock, allowlistPath)
    expect(violations).toEqual([])
  })
})

describe('packageName', () => {
  it('extracts package names from specifiers', () => {
    expect(packageName('react')).toBe('react')
    expect(packageName('@scope/pkg/sub/path')).toBe('@scope/pkg')
    expect(packageName('./local')).toBeNull()
    expect(packageName('@/lib/db')).toBeNull()
    expect(packageName('node:fs')).toBeNull()
  })
})

describe('findUnusedDeps', () => {
  it('reports deps never imported and counts script usage', () => {
    const pkgDir = mkdtempSync(join(tmpdir(), 'dep-pkg-'))
    mkdirSync(join(pkgDir, 'lib'), { recursive: true })
    writeFileSync(
      join(pkgDir, 'package.json'),
      JSON.stringify({
        scripts: { dev: 'cross-env next dev' },
        dependencies: { react: '^19', unusedpkg: '^1.0.0', 'script-tool': '^1.0.0' },
        devDependencies: {},
      }),
    )
    writeFileSync(join(pkgDir, 'lib', 'a.ts'), `import React from 'react'\n`)
    // script-tool is only invoked via npm scripts
    writeFileSync(
      join(pkgDir, 'package.json'),
      JSON.stringify({
        scripts: { build: 'script-tool build' },
        dependencies: { react: '^19', unusedpkg: '^1.0.0', 'script-tool': '^1.0.0' },
      }),
    )
    const { unused } = findUnusedDeps(pkgDir)
    expect(unused).toEqual(['unusedpkg'])
    rmSync(pkgDir, { recursive: true, force: true })
  })
})
