// Custom ESLint rule: route handlers must not compare `<expr>.userId` with
// `===`/`!==` inline to decide ownership. Use the helpers in
// lib/authorization.ts (isResourceOwner, isOwnerOrAdmin, isInvoiceTeamMember)
// instead, so ownership logic lives in one place and reads consistently.
//
// Existing violations are grandfathered via
// eslint-rules/no-inline-userid-check.allowlist.json — a shrinking target:
// remove entries as routes are migrated; never add new ones.

import { readFileSync, existsSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const RULES_DIR = dirname(fileURLToPath(import.meta.url))
export const ALLOWLIST_PATH = join(RULES_DIR, 'no-inline-userid-check.allowlist.json')

export function loadAllowlist() {
  if (!existsSync(ALLOWLIST_PATH)) return new Set()
  const entries = JSON.parse(readFileSync(ALLOWLIST_PATH, 'utf8'))
  return new Set(entries.map((e) => (typeof e === 'string' ? e : e.file)))
}

function toRepoPath(filename, cwd) {
  const rel = relative(cwd, filename)
  return rel || filename
}

function isUserIdMemberAccess(node) {
  return (
    node.type === 'MemberExpression' &&
    !node.computed &&
    node.property.type === 'Identifier' &&
    node.property.name === 'userId'
  )
}

const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Forbid inline `.userId === / !== ` ownership comparisons in route code; use lib/authorization.ts helpers',
    },
    schema: [],
    messages: {
      noInlineUserIdCheck:
        'Inline `.userId {{operator}}` ownership comparisons are not allowed in route code. ' +
        'Use isResourceOwner()/isOwnerOrAdmin()/isInvoiceTeamMember() from lib/authorization.ts instead. ' +
        'If this is a pre-existing violation being migrated, it must already be listed in ' +
        'eslint-rules/no-inline-userid-check.allowlist.json.',
    },
  },
  create(context) {
    const cwd = context.cwd ?? process.cwd()
    const repoPath = toRepoPath(context.filename, cwd)
    // The helpers themselves (and any other lib/ code) legitimately compare
    // userId directly — that's where the single source of truth lives.
    if (repoPath === 'lib' || repoPath.startsWith('lib/')) return {}
    const allowlist = loadAllowlist()
    if (allowlist.has(repoPath) || allowlist.has(context.filename)) return {}

    return {
      BinaryExpression(node) {
        if (node.operator !== '===' && node.operator !== '!==') return
        if (!isUserIdMemberAccess(node.left) && !isUserIdMemberAccess(node.right)) return

        context.report({
          node,
          messageId: 'noInlineUserIdCheck',
          data: { operator: node.operator },
        })
      },
    }
  },
}

export default rule
