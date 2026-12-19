import { NextResponse } from 'next/server'
import { prisma } from './db'
import { sharedCache } from './shared-cache'
import { logger } from './logger'

/**
 * Kill-switch guards for money-moving paths.
 *
 * Admins engage/disengage switches via /api/admin/kill-switches/[key]/{engage,disengage},
 * which persist a KillSwitch row and mirror the state into `sharedCache` under
 * `killswitch:<key>`. `assertKillSwitchDisengaged` reads that cache first and
 * falls back to the database, caching DB results for a short TTL so a hot
 * path does not hit Postgres per request.
 *
 * While a switch is engaged, guarded routes return HTTP 503 with a stable
 * `KILL_SWITCH_ENGAGED` code and a `Retry-After` header so clients and
 * webhook providers back off instead of retry-storming.
 */

export const KILL_SWITCH_ENGAGED_CODE = 'KILL_SWITCH_ENGAGED'
export const KILL_SWITCH_RETRY_AFTER_SECONDS = 30
/** How long a disengaged/missing state read from the DB is trusted. */
const STATE_CACHE_TTL_MS = 5_000

/** Canonical switch keys guarded by this module. */
export const KILL_SWITCH_KEYS = {
  withdrawals: 'withdrawals',
  payouts: 'payouts',
  collectiveWallets: 'collective-wallets',
  moonpay: 'moonpay',
} as const

export type KillSwitchKey = (typeof KILL_SWITCH_KEYS)[keyof typeof KILL_SWITCH_KEYS] | (string & {})

export class KillSwitchEngagedError extends Error {
  readonly code = KILL_SWITCH_ENGAGED_CODE
  readonly key: string
  readonly incidentRef: string | null
  readonly retryAfterSeconds: number

  constructor(key: string, incidentRef: string | null, retryAfterSeconds = KILL_SWITCH_RETRY_AFTER_SECONDS) {
    super(`Kill switch '${key}' is engaged${incidentRef ? ` (incident ${incidentRef})` : ''}`)
    this.name = 'KillSwitchEngagedError'
    this.key = key
    this.incidentRef = incidentRef
    this.retryAfterSeconds = retryAfterSeconds
  }
}

interface KillSwitchState {
  status: string
  incidentRef: string | null
}

function normalizeKey(key: string): string {
  return key.trim().toLowerCase()
}

function stateCacheKey(key: string): string {
  return `killswitch:${normalizeKey(key)}`
}

/** Drop the cached state so the next read hits the database. */
export function invalidateKillSwitchCache(key: string): void {
  sharedCache.delete(stateCacheKey(key))
}

async function readKillSwitchState(key: string): Promise<KillSwitchState> {
  const cleanKey = normalizeKey(key)
  const cached = sharedCache.getEntry<KillSwitchState>(stateCacheKey(cleanKey))
  if (cached.found) {
    return cached.value as KillSwitchState
  }

  const row = await prisma.killSwitch.findUnique({
    where: { key: cleanKey },
    select: { status: true, incidentRef: true },
  })

  const state: KillSwitchState = {
    status: row?.status ?? 'disengaged',
    incidentRef: row?.incidentRef ?? null,
  }
  // Cache briefly — including "missing/disengaged" — so guards stay cheap.
  sharedCache.set(stateCacheKey(cleanKey), state, STATE_CACHE_TTL_MS)
  return state
}

export async function isKillSwitchEngaged(key: string): Promise<boolean> {
  const state = await readKillSwitchState(key)
  return state.status === 'engaged'
}

/**
 * Throws KillSwitchEngagedError when the switch is engaged; resolves otherwise.
 * Database errors propagate (callers should fail closed or return 500).
 */
export async function assertKillSwitchDisengaged(key: string): Promise<void> {
  const cleanKey = normalizeKey(key)
  const state = await readKillSwitchState(cleanKey)
  if (state.status === 'engaged') {
    logger.warn({ key: cleanKey, incidentRef: state.incidentRef }, 'Request blocked by engaged kill switch')
    throw new KillSwitchEngagedError(cleanKey, state.incidentRef)
  }
}

/**
 * Route-handler convenience wrapper: returns a 503 NextResponse while the
 * switch is engaged, or null when clear. Non-kill-switch errors (e.g. DB
 * failures) are rethrown so money paths fail loudly rather than silently
 * proceeding.
 */
export async function killSwitchGuard(key: string): Promise<NextResponse | null> {
  try {
    await assertKillSwitchDisengaged(key)
    return null
  } catch (error) {
    if (error instanceof KillSwitchEngagedError) {
      return NextResponse.json(
        {
          error: error.message,
          code: error.code,
          killSwitch: error.key,
          incidentRef: error.incidentRef,
        },
        {
          status: 503,
          headers: { 'Retry-After': String(error.retryAfterSeconds) },
        },
      )
    }
    throw error
  }
}
