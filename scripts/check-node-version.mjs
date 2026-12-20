#!/usr/bin/env node
/**
 * Verifies that every source of truth for the Node.js version agrees:
 *   - .nvmrc                      (local dev / nvm / CI node-version-file)
 *   - package.json engines.node  (engine-strict npm installs)
 *   - .github/workflows/*.yml    (setup-node must use node-version-file: .nvmrc)
 *   - docs/DEVOPS.md             (must document the canonical version + Vercel setting)
 *
 * Exits non-zero with a readable report when anything disagrees.
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const failures = []
const notes = []

function fail(msg) {
  failures.push(msg)
}
function note(msg) {
  notes.push(msg)
}

// ---------- minimal semver (major.minor.patch only, no prerelease) ----------
function parseVersion(v) {
  const m = String(v).trim().replace(/^v/, '').match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?$/)
  if (!m) return null
  return [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)]
}

function cmp(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] - b[i]
  }
  return 0
}

// Splits a range on `||`, then evaluates each comparator set (space separated,
// ANDed). Supports >= <= > < = ^ ~ bare versions, partials and x-wildcards,
// and hyphen ranges (`1.2.3 - 2.0.0`).
function satisfies(version, range) {
  const v = Array.isArray(version) ? version : parseVersion(version)
  if (!v) return false
  const orSets = String(range).split('||').map((s) => s.trim()).filter(Boolean)
  return orSets.some((set) => satisfiesSet(v, set))
}

function satisfiesSet(v, set) {
  // Hyphen range: "a - b" means >=a <=b
  const hyphen = set.match(/^(.+?)\s+-\s+(.+)$/)
  if (hyphen) {
    const lo = parseVersion(hyphen[1].trim())
    const hi = parseVersion(hyphen[2].trim())
    if (lo && hi) return cmp(v, lo) >= 0 && cmp(v, hi) <= 0
  }

  const comparators = set.split(/\s+/).filter(Boolean)
  return comparators.every((c) => satisfiesComparator(v, c))
}

function satisfiesComparator(v, c) {
  const m = c.match(/^(>=|<=|>|<|=|\^|~)?\s*v?(\d+|x|X|\*)(?:\.(\d+|x|X|\*))?(?:\.(\d+|x|X|\*))?$/)
  if (!m) return false
  const [, op = '=', a, b, d] = m
  const parts = [a, b, d].map((p) => (p === undefined || /x/i.test(p) ? null : Number(p)))

  // Wildcards / partials behave like a range on the specified precision.
  if (op === '=' && (parts[1] === null || parts[2] === null)) {
    const lower = [Number(a), parts[1] ?? 0, parts[2] ?? 0]
    const upper = [Number(a) + (parts[1] === null ? 1 : 0), parts[1] === null ? 0 : parts[1] + 1, 0]
    return cmp(v, lower) >= 0 && cmp(v, upper) < 0
  }

  const target = [Number(a), parts[1] ?? 0, parts[2] ?? 0]
  switch (op) {
    case '>=': return cmp(v, target) >= 0
    case '<=': return cmp(v, target) <= 0
    case '>': return cmp(v, target) > 0
    case '<': return cmp(v, target) < 0
    case '=': return cmp(v, target) === 0
    case '^': {
      // ^X.Y.Z := >=X.Y.Z <(X+1).0.0 ; ^0.Y.Z := <0.(Y+1).0
      const upper =
        target[0] > 0
          ? [target[0] + 1, 0, 0]
          : target[1] > 0
            ? [0, target[1] + 1, 0]
            : [0, 0, target[2] + 1]
      return cmp(v, target) >= 0 && cmp(v, upper) < 0
    }
    case '~': {
      const upper = [target[0], target[1] + 1, 0]
      return cmp(v, target) >= 0 && cmp(v, upper) < 0
    }
    default:
      return false
  }
}

// ---------- 1. .nvmrc ----------
const nvmrcPath = join(root, '.nvmrc')
let nvmrcVersion = null
if (!existsSync(nvmrcPath)) {
  fail('.nvmrc is missing — contributors and CI need a single source of truth for the Node version')
} else {
  const raw = readFileSync(nvmrcPath, 'utf8').trim().split('\n')[0].trim()
  nvmrcVersion = parseVersion(raw)
  if (!nvmrcVersion) {
    fail(`.nvmrc contains '${raw}' which is not a plain Node version (expected e.g. "22" or "22.11.0")`)
  } else {
    note(`.nvmrc pins Node ${raw}`)
  }
}

// ---------- 2. package.json engines ----------
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const enginesNode = pkg.engines?.node
if (!enginesNode) {
  fail('package.json has no engines.node field')
} else if (nvmrcVersion && !satisfies(nvmrcVersion, enginesNode)) {
  fail(`package.json engines.node "${enginesNode}" does not include the .nvmrc version ${nvmrcVersion.join('.')}`)
} else {
  note(`package.json engines.node = "${enginesNode}"`)
}

// ---------- 3. other version files must not disagree ----------
for (const f of ['.node-version', '.tool-versions']) {
  const p = join(root, f)
  if (!existsSync(p)) continue
  const content = readFileSync(p, 'utf8')
  if (f === '.node-version') {
    const v = parseVersion(content.trim())
    if (nvmrcVersion && v && cmp(v, nvmrcVersion) !== 0) {
      fail(`${f} pins ${content.trim()} but .nvmrc pins a different version — keep them in sync or remove ${f}`)
    }
  } else {
    const nodeLine = content.split('\n').find((l) => l.trim().startsWith('nodejs '))
    if (nodeLine && nvmrcVersion) {
      const v = parseVersion(nodeLine.trim().split(/\s+/)[1])
      if (v && v[0] !== nvmrcVersion[0]) {
        fail(`${f} pins nodejs ${nodeLine.trim().split(/\s+/)[1]} but .nvmrc major is ${nvmrcVersion[0]}`)
      }
    }
  }
}

// ---------- 4. GitHub workflows must use node-version-file ----------
const workflowsDir = join(root, '.github', 'workflows')
const workflowFiles = existsSync(workflowsDir)
  ? readdirSync(workflowsDir).filter((f) => /\.ya?ml$/.test(f))
  : []
for (const file of workflowFiles) {
  const text = readFileSync(join(workflowsDir, file), 'utf8')
  const lines = text.split('\n')
  lines.forEach((line, i) => {
    if (/uses:\s*actions\/setup-node@/.test(line)) {
      // Look ahead a few lines for the `with:` block keys
      const window = lines.slice(i, i + 8).join('\n')
      if (/node-version-file:\s*['"]?\.nvmrc['"]?/.test(window)) {
        note(`${file}:${i + 1} setup-node uses node-version-file: .nvmrc`)
      } else if (/^\s*node-version\s*:/.test(window)) {
        fail(`${file}:${i + 1} setup-node pins a literal node-version — use node-version-file: .nvmrc so CI cannot drift from .nvmrc`)
      } else {
        fail(`${file}:${i + 1} setup-node has no node-version / node-version-file — add node-version-file: .nvmrc`)
      }
    }
  })
}
if (workflowFiles.length === 0) {
  fail('no workflow files found under .github/workflows')
}

// ---------- 5. docs must record the canonical version + Vercel setting ----------
const devopsPath = join(root, 'docs', 'DEVOPS.md')
if (!existsSync(devopsPath)) {
  fail('docs/DEVOPS.md is missing')
} else {
  const devops = readFileSync(devopsPath, 'utf8')
  if (!devops.includes('.nvmrc')) {
    fail('docs/DEVOPS.md does not mention .nvmrc — document the canonical Node version and the Vercel project setting')
  }
  if (nvmrcVersion && !devops.includes(`Node.js ${nvmrcVersion[0]}`) && !devops.includes(`node-version-file`)) {
    fail(`docs/DEVOPS.md does not state that the project runs on Node.js ${nvmrcVersion[0]} — note it and the matching Vercel Node version`)
  } else {
    note('docs/DEVOPS.md documents the Node version source')
  }
}

// ---------- report ----------
for (const n of notes) console.log(`  ok  ${n}`)
if (failures.length > 0) {
  console.error('\nNode version consistency check FAILED:\n')
  for (const f of failures) console.error(`  FAIL  ${f}`)
  console.error('\nSee docs/DEVOPS.md "Node.js version" for the canonical setup.')
  process.exit(1)
}
console.log('\nNode version sources are consistent.')
