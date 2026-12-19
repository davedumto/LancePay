import { prisma } from './db'
import { sharedCache } from './shared-cache'
import { logger } from './logger'

/**
 * Runtime evaluator for FeatureFlag rows managed via /api/admin/feature-flags.
 *
 * `isEnabled(key, context)` resolves a flag for a specific user context:
 *   1. Flag must exist, not be archived, not be killed, and be enabled.
 *   2. When cohortRules are present, EVERY rule must match the context
 *      (cohort-targeted flags ignore rolloutPercentage).
 *   3. Otherwise the user is bucketed deterministically by
 *      hash(flagKey + userId) into [0,100) and included when the bucket is
 *      below rolloutPercentage — so a given user always gets the same answer
 *      while the rollout percentage can be raised safely.
 *
 * Flag rows are cached in sharedCache for a few seconds so evaluation stays
 * cheap; admin writes call `invalidateFeatureFlagCache`.
 *
 * Every evaluation returns a `reason` code (and logs it at debug level with
 * the flag key/version only — never user data) so rollouts can be debugged.
 */

export interface FeatureFlagContext {
  userId?: string | null
  email?: string | null
  role?: string | null
  tier?: string | null
  country?: string | null
  isKycVerified?: boolean | null
  environment?: string | null
  device?: string | null
  platform?: string | null
  version?: string | null
  ip?: string | null
  [key: string]: unknown
}

export interface FeatureFlagEvaluation {
  enabled: boolean
  reason: string
  flagKey: string
  flagVersion?: number
}

interface CohortRule {
  id?: string
  name?: string
  field?: string
  operator?: string
  value?: unknown
}

interface CachedFlag {
  key: string
  enabled: boolean
  killed: boolean
  archived: boolean
  rolloutPercentage: number
  cohortRules: unknown
  version: number
} | null

/** How long an evaluated flag row is trusted before re-reading the DB. */
const FLAG_CACHE_TTL_MS = 10_000

function flagCacheKey(key: string): string {
  return `featureflag:${key.trim().toLowerCase()}`
}

/** Drop the cached flag row after an admin create/update/kill. */
export function invalidateFeatureFlagCache(key: string): void {
  sharedCache.delete(flagCacheKey(key))
}

/** FNV-1a 32-bit hash — deterministic across processes and restarts. */
function stableHash(input: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

/** Deterministic bucket in [0, 100) for a flag+subject pair. */
function rolloutBucket(dedupeKey: string): number {
  return stableHash(dedupeKey) % 100
}

async function readFlag(key: string): Promise<CachedFlag> {
  const cleanKey = key.trim().toLowerCase()
  const cached = sharedCache.getEntry<CachedFlag>(flagCacheKey(cleanKey))
  if (cached.found) {
    return cached.value as CachedFlag
  }

  const row = await prisma.featureFlag.findUnique({
    where: { key: cleanKey },
    select: {
      key: true,
      enabled: true,
      killed: true,
      archived: true,
      rolloutPercentage: true,
      cohortRules: true,
      version: true,
    },
  })

  sharedCache.set(flagCacheKey(cleanKey), row, FLAG_CACHE_TTL_MS)
  return row as CachedFlag
}

function normalizeScalar(value: unknown): string | number | boolean | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value
  return String(value)
}

function valuesEqual(a: unknown, b: unknown): boolean {
  const na = normalizeScalar(a)
  const nb = normalizeScalar(b)
  if (na === null || nb === null) return na === nb
  if (typeof na === 'boolean' || typeof nb === 'boolean') return Boolean(na) === Boolean(nb)
  if (typeof na === 'number' && typeof nb === 'number') return na === nb
  return String(na).toLowerCase() === String(nb).toLowerCase()
}

function toNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
    return Number(value)
  }
  return null
}

function ruleMatches(rule: CohortRule, flagKey: string, context: FeatureFlagContext): boolean {
  const field = rule.field
  const operator = rule.operator
  if (!field || !operator) return false

  const actual = context[field]
  const subject = context.userId ?? context.email ?? 'anonymous'

  switch (operator) {
    case 'equals':
      return actual !== undefined && actual !== null && valuesEqual(actual, rule.value)
    case 'not_equals':
      return actual === undefined || actual === null || !valuesEqual(actual, rule.value)
    case 'in': {
      if (!Array.isArray(rule.value)) return false
      return rule.value.some((v) => valuesEqual(actual, v))
    }
    case 'not_in': {
      if (!Array.isArray(rule.value)) return true
      return !rule.value.some((v) => valuesEqual(actual, v))
    }
    case 'contains':
      return (
        actual !== undefined &&
        actual !== null &&
        String(actual).toLowerCase().includes(String(rule.value ?? '').toLowerCase())
      )
    case 'greater_than': {
      const a = toNumber(actual)
      const b = toNumber(rule.value)
      return a !== null && b !== null && a > b
    }
    case 'less_than': {
      const a = toNumber(actual)
      const b = toNumber(rule.value)
      return a !== null && b !== null && a < b
    }
    case 'matches': {
      if (actual === undefined || actual === null) return false
      try {
        return new RegExp(String(rule.value)).test(String(actual))
      } catch {
        return false
      }
    }
    case 'percentage': {
      const pct = toNumber(rule.value)
      if (pct === null) return false
      const bucketKey = `${flagKey}:${rule.id ?? rule.field ?? 'rule'}:${subject}`
      return rolloutBucket(bucketKey) < pct
    }
    default:
      return false
  }
}

/**
 * Evaluate a feature flag for a user context. Deterministic: identical
 * (flag, context) inputs always produce the identical result until the flag
 * row itself changes (or the short cache TTL expires).
 */
export async function evaluateFeatureFlag(
  key: string,
  context: FeatureFlagContext = {},
): Promise<FeatureFlagEvaluation> {
  const cleanKey = key.trim().toLowerCase()
  const flag = await readFlag(cleanKey)

  const done = (enabled: boolean, reason: string): FeatureFlagEvaluation => ({
    enabled,
    reason,
    flagKey: cleanKey,
    flagVersion: flag?.version,
  })

  if (!flag) return done(false, 'flag_not_found')
  if (flag.archived) return done(false, 'archived')
  if (flag.killed) return done(false, 'killed')
  if (!flag.enabled) return done(false, 'disabled')

  const rules = Array.isArray(flag.cohortRules) ? (flag.cohortRules as CohortRule[]) : []
  if (rules.length > 0) {
    const matched = rules.every((rule) => ruleMatches(rule, cleanKey, context))
    return done(matched, matched ? 'cohort_match' : 'cohort_mismatch')
  }

  const subject = context.userId ?? context.email ?? 'anonymous'
  const pct = flag.rolloutPercentage
  if (pct >= 100) return done(true, 'full_rollout')
  if (pct <= 0) return done(false, 'zero_rollout')

  const bucket = rolloutBucket(`${cleanKey}:${subject}`)
  return done(bucket < pct, bucket < pct ? 'rollout_included' : 'outside_rollout')
}

/**
 * Boolean convenience wrapper. The evaluation reason is recorded via
 * logger.debug with the flag key and version only — never user identifiers.
 */
export async function isEnabled(key: string, context: FeatureFlagContext = {}): Promise<boolean> {
  const evaluation = await evaluateFeatureFlag(key, context)
  logger.debug(
    { flagKey: evaluation.flagKey, reason: evaluation.reason, flagVersion: evaluation.flagVersion },
    'feature flag evaluation',
  )
  return evaluation.enabled
}
