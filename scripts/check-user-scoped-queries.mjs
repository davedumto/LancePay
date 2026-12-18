#!/usr/bin/env node
// Static check: every prisma read/write on a user-scoped model inside
// app/api route handlers must filter by the authenticated userId (or carry an
// explicit `// user-scope-allow: <reason>` comment).
//
// Usage: node scripts/check-user-scoped-queries.mjs [--json]
// Exit code 1 when unallowlisted findings exist.

import ts from 'typescript'
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs'
import { join, relative } from 'node:path'

const ROOT = new URL('..', import.meta.url).pathname
const API_DIR = join(ROOT, 'app', 'api')

// Prisma client property names (camelCase) for models whose rows belong to a
// single user and therefore must be filtered by userId/ownership in routes.
export const USER_SCOPED_MODELS = new Set([
  'invoice',
  'invoiceMessage',
  'invoiceLineItem',
  'invoiceAttachment',
  'invoiceCollaborator',
  'invoiceTag',
  'invoiceTemplate',
  'invoicePublicLink',
  'invoiceFxLock',
  'paymentReminder',
  'paymentPlan',
  'paymentPlanInstallment',
  'paymentAdvance',
  'manualPayment',
  'bankAccount',
  'paymentMethod',
  'contact',
  'transaction',
  'withdrawalTransaction',
  'userWithdrawalBalance',
  'withdrawalLedgerAudit',
  'subscription',
  'payoutBatch',
  'payoutItem',
  'apiKey',
  'userWebhook',
  'webhookDelivery',
  'pushSubscription',
  'bulkInvoiceJob',
])

// Methods that take a `where` and therefore must be ownership-scoped.
// `create` has no where clause and is excluded.
const SCOPED_METHODS = new Set([
  'findUnique',
  'findUniqueOrThrow',
  'findFirst',
  'findFirstOrThrow',
  'findMany',
  'count',
  'aggregate',
  'groupBy',
  'update',
  'updateMany',
  'updateManyAndReturn',
  'delete',
  'deleteMany',
  'upsert',
])

// Ownership markers accepted inside the call arguments.
const OWNERSHIP_RE =
  /\b(userId|ownerId|ownerUserId|createdById|accountId|user\s*:|owner\s*:|user\.id|auth\.userId)\b/

const ALLOW_COMMENT_RE = /user-scope-allow\s*:/

export const ALLOWLIST_PATH = join(
  ROOT,
  'tests',
  'fixtures',
  'user-scope-allowlist.json',
)

export function loadAllowlist() {
  if (!existsSync(ALLOWLIST_PATH)) return []
  return JSON.parse(readFileSync(ALLOWLIST_PATH, 'utf8'))
}

export function defaultReasonFor(file) {
  if (file.includes('/admin/')) return 'admin route: cross-user access is the feature'
  if (file.includes('/webhooks/'))
    return 'webhook ingress: request is authenticated by provider signature, not a user session'
  if (file.includes('/cron/')) return 'cron job: system context, no user session'
  return 'pre-existing finding pending audit: verify ownership is enforced earlier in the handler'
}

function allowlistKey(f) {
  return `${f.file}:${f.line}`
}

function* walk(dir) {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry)
    if (statSync(p).isDirectory()) yield* walk(p)
    else if (entry === 'route.ts' || entry === 'route.tsx') yield p
  }
}

function isPrismaReceiver(expr) {
  // `prisma.<model>.<method>` or `tx.<model>.<method>`
  return (
    ts.isIdentifier(expr) &&
    (expr.text === 'prisma' || expr.text === 'tx' || expr.text === 'client')
  )
}

export function findFindingsInFile(filePath) {
  const text = readFileSync(filePath, 'utf8')
  const sf = ts.createSourceFile(
    filePath,
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  )
  const findings = []
  const fileAllowlisted = ALLOW_COMMENT_RE.test(text)

  function visit(node) {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      SCOPED_METHODS.has(node.expression.name.text) &&
      ts.isPropertyAccessExpression(node.expression.expression) &&
      USER_SCOPED_MODELS.has(node.expression.expression.name.text) &&
      isPrismaReceiver(node.expression.expression.expression)
    ) {
      const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf))
      const callText = node.getText(sf)
      const scoped = OWNERSHIP_RE.test(callText)
      const lineText = text.split('\n')[line] ?? ''
      const lineAllowlisted = ALLOW_COMMENT_RE.test(lineText)
      if (!scoped && !fileAllowlisted && !lineAllowlisted) {
        findings.push({
          file: relative(ROOT, filePath),
          line: line + 1,
          model: node.expression.expression.name.text,
          method: node.expression.name.text,
          snippet: callText.slice(0, 120),
        })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return findings
}

export function findAllFindings() {
  const findings = []
  for (const file of walk(API_DIR)) {
    findings.push(...findFindingsInFile(file))
  }
  return findings
}

export function evaluate(findings, allowlist = loadAllowlist()) {
  const allowed = new Set(allowlist.map((a) => `${a.file}:${a.line}`))
  const unallowlisted = findings.filter((f) => !allowed.has(allowlistKey(f)))
  const liveKeys = new Set(findings.map(allowlistKey))
  const stale = allowlist.filter((a) => !liveKeys.has(`${a.file}:${a.line}`))
  return { unallowlisted, stale }
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  const findings = findAllFindings()
  if (process.argv.includes('--emit-allowlist')) {
    const entries = findings.map((f) => ({
      file: f.file,
      line: f.line,
      model: f.model,
      method: f.method,
      reason: defaultReasonFor(f.file),
    }))
    console.log(JSON.stringify(entries, null, 2))
    process.exit(0)
  }
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(findings, null, 2))
  } else {
    const { unallowlisted, stale } = evaluate(findings)
    for (const f of unallowlisted) {
      console.log(`${f.file}:${f.line}  ${f.model}.${f.method}  ${f.snippet}`)
    }
    for (const s of stale) {
      console.log(`STALE ${s.file}:${s.line}`)
    }
    console.log(
      `\n${unallowlisted.length} unallowlisted, ${stale.length} stale allowlist entrie(s)`,
    )
  }
  const { unallowlisted, stale } = evaluate(findings)
  process.exit(unallowlisted.length || stale.length ? 1 : 0)
}
