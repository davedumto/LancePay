#!/usr/bin/env node
// Route hardening audit: scans app/api/**/route.ts(x) files and reports which
// handlers lack authentication, rate limiting and/or input validation, sorted
// by risk (money-moving write routes first).
//
// Usage:
//   node scripts/route-audit.mjs            # table to stdout
//   node scripts/route-audit.mjs --json     # JSON array for CI trend tracking
//   node scripts/route-audit.mjs --root <dir>

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const AUTH_RE =
  /verifyAuthToken|verifyAdmin|getAuthenticatedUser|requireAuth|authenticateRequest|authorization|getSession|CRON_SECRET|api[-_]?key|timingSafeEqual|verify[A-Za-z]*Signature|verifyPrivy|verifyMoonPay|isAdmin|privy|x-api-key/i
const RATE_LIMIT_RE = /rate[-_ ]?limit|checkRateLimit|RATE_LIMIT|throttle|too many requests/i
const VALIDATION_RE =
  /safeParse|z\.object|z\.enum|readJsonBody|readTextBody|validateBody|parseBody|ajv|joi|valibot|yup|schema\.parse|\.parse\(body|PayloadTooLarge/i
const METHOD_RE = /export\s+async\s+function\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)/g

// Path segments that indicate the route moves money or triggers side effects
// with financial impact.
const MONEY_PATH_RE =
  /withdraw|payment|payout|transaction|invoice|webhook|offramp|moonpay|bank|escrow|swap|refund|tip|checkout|\/pay|billing|subscription|anchor|settlement|ledger|reconcil|fx|currency|dispute|deposit|transfer|salary|invoice/i

export const RISK_WEIGHTS = { money: 4, write: 2, noAuth: 3, noRateLimit: 1, noValidation: 1 }

export function auditSource(source) {
  const methods = [...source.matchAll(METHOD_RE)].map((m) => m[1])
  return {
    methods,
    hasAuth: AUTH_RE.test(source),
    hasRateLimit: RATE_LIMIT_RE.test(source),
    hasValidation: VALIDATION_RE.test(source),
  }
}

export function riskScore({ methods, hasAuth, hasRateLimit, hasValidation }, path) {
  const isWrite = methods.some((m) => m !== 'GET' && m !== 'HEAD' && m !== 'OPTIONS')
  const isMoney = MONEY_PATH_RE.test(path)
  let score = 0
  if (isMoney) score += RISK_WEIGHTS.money
  if (isWrite) score += RISK_WEIGHTS.write
  if (!hasAuth) score += RISK_WEIGHTS.noAuth
  if (isWrite && !hasRateLimit) score += RISK_WEIGHTS.noRateLimit
  if (isWrite && !hasValidation) score += RISK_WEIGHTS.noValidation
  return score
}

export function auditRouteFile(filePath, source) {
  const signals = auditSource(source)
  const rel = filePath.replace(/\\/g, '/')
  const score = riskScore(signals, rel)
  return {
    path: rel,
    methods: signals.methods,
    hasAuth: signals.hasAuth,
    hasRateLimit: signals.hasRateLimit,
    hasValidation: signals.hasValidation,
    moneyMoving: MONEY_PATH_RE.test(rel),
    riskScore: score,
  }
}

function* walk(dir) {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry)
    if (statSync(p).isDirectory()) yield* walk(p)
    else if (/route\.tsx?$/.test(entry)) yield p
  }
}

export function auditRoutes(rootDir) {
  const apiDir = join(rootDir, 'app', 'api')
  const results = []
  try {
    for (const file of walk(apiDir)) {
      results.push(auditRouteFile(relative(rootDir, file), readFileSync(file, 'utf8')))
    }
  } catch {
    // no app/api directory
  }
  return results.sort((a, b) => b.riskScore - a.riskScore || a.path.localeCompare(b.path))
}

function printTable(rows) {
  const header = ['risk', 'auth', 'rate', 'valid', 'money', 'methods', 'path']
  const lines = rows.map((r) => [
    String(r.riskScore),
    r.hasAuth ? 'yes' : 'NO',
    r.hasRateLimit ? 'yes' : 'NO',
    r.hasValidation ? 'yes' : 'NO',
    r.moneyMoving ? 'yes' : '-',
    r.methods.join(',') || '-',
    r.path,
  ])
  const widths = header.map((h, i) =>
    Math.max(h.length, ...lines.map((l) => l[i].length)),
  )
  const fmt = (cells) => cells.map((c, i) => c.padEnd(widths[i])).join('  ')
  console.log(fmt(header))
  console.log(widths.map((w) => '-'.repeat(w)).join('  '))
  for (const l of lines) console.log(fmt(l))
  console.log(`\n${rows.length} route files audited`)
}

const isMain = process.argv[1] && import.meta.url === `file://${process.argv[1]}`
if (isMain) {
  const args = process.argv.slice(2)
  const rootIdx = args.indexOf('--root')
  const rootDir = rootIdx !== -1 ? args[rootIdx + 1] : process.cwd()
  const rows = auditRoutes(rootDir)
  if (args.includes('--json')) {
    console.log(JSON.stringify(rows, null, 2))
  } else {
    printTable(rows)
  }
}
