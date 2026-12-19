// Custom ESLint rule: money-moving Prisma models may only be accessed from
// lib/ service modules. Route handlers under app/ must delegate to services
// (see CONTRIBUTING.md "Money path rules").
//
// Existing violations are grandfathered via
// eslint-rules/money-models-lib-only.allowlist.json — a shrinking target:
// remove entries as routes are migrated to lib services; never add new ones.

import { readFileSync, existsSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const RULES_DIR = dirname(fileURLToPath(import.meta.url))
export const ALLOWLIST_PATH = join(
  RULES_DIR,
  'money-models-lib-only.allowlist.json',
)

export const MONEY_MOVING_MODELS = new Set([
  'transaction',
  'withdrawalTransaction',
  'userWithdrawalBalance',
  'withdrawalLedgerAudit',
])

const PRISMA_RECEIVERS = new Set(['prisma', 'tx'])

export function loadAllowlist() {
  if (!existsSync(ALLOWLIST_PATH)) return new Set()
  const entries = JSON.parse(readFileSync(ALLOWLIST_PATH, 'utf8'))
  return new Set(entries.map((e) => (typeof e === 'string' ? e : e.file)))
}

function toRepoPath(filename, cwd) {
  const rel = relative(cwd, filename)
  return rel || filename
}

const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Forbid direct prisma access to money-moving models outside lib services',
    },
    schema: [],
    messages: {
      noDirectMoneyModelAccess:
        'Direct prisma.{{model}} access is not allowed in route/component code. ' +
        'Move this logic into a lib/ service (see CONTRIBUTING.md "Money path rules"). ' +
        'If this is a pre-existing violation being migrated, it must already be ' +
        'listed in eslint-rules/money-models-lib-only.allowlist.json.',
    },
  },
  create(context) {
    const cwd = context.cwd ?? process.cwd()
    const repoPath = toRepoPath(context.filename, cwd)
    // Money-moving models are allowed inside lib/ services — that is where
    // the invariants live.
    if (repoPath === 'lib' || repoPath.startsWith('lib/')) return {}
    const allowlist = loadAllowlist()
    if (allowlist.has(repoPath) || allowlist.has(context.filename)) return {}

    return {
      CallExpression(node) {
        const callee = node.callee
        if (callee.type !== 'MemberExpression') return
        const method = callee.property
        if (method.type !== 'Identifier') return
        const modelAccess = callee.object
        if (modelAccess.type !== 'MemberExpression') return
        const model = modelAccess.property
        const receiver = modelAccess.object
        if (model.type !== 'Identifier' || receiver.type !== 'Identifier') return
        if (!MONEY_MOVING_MODELS.has(model.name)) return
        if (!PRISMA_RECEIVERS.has(receiver.name)) return

        context.report({
          node,
          messageId: 'noDirectMoneyModelAccess',
          data: { model: model.name },
        })
      },
    }
  },
}

export default rule
