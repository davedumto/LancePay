import type { AuthTokenClaims } from '@privy-io/server-auth'
import { logger } from '@/lib/logger'

// E2E test auth bypass. Active only when E2E_TEST_MODE=1 and never in
// production. Tokens of the form `e2e-test-<privyId>` are accepted as
// verified claims for the user whose `privyId` matches, letting Playwright
// suites exercise authenticated routes without a real Privy session.
//
// This must stay opt-in via env: production builds ignore it entirely.

const E2E_TOKEN_PREFIX = 'e2e-test-'

export class E2EBypassInProductionError extends Error {
  constructor() {
    super(
      'E2E_TEST_MODE=1 is set with NODE_ENV=production. The e2e auth bypass must never ' +
        'be enabled in production — unset E2E_TEST_MODE or fix the environment configuration.'
    )
    this.name = 'E2EBypassInProductionError'
  }
}

function isE2ETestModeVariableSet(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.E2E_TEST_MODE === '1'
}

export function isE2ETestModeEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return isE2ETestModeVariableSet(env) && env.NODE_ENV !== 'production'
}

let warnedForProcess = false

/**
 * Fails startup when `E2E_TEST_MODE=1` is set alongside `NODE_ENV=production`
 * — call this once, early, from `instrumentation.ts`. `isE2ETestModeEnabled`
 * already refuses the bypass at request time regardless, but a production
 * deploy that is misconfigured this way should never boot quietly; it should
 * fail loudly so the misconfiguration gets fixed before anyone notices the
 * bypass silently did nothing.
 *
 * Logs a one-time warning (not an error) when the bypass is active in a
 * non-production environment, so it's visible in logs without failing dev/
 * preview boots.
 */
export function assertE2EBypassSafe(env: NodeJS.ProcessEnv = process.env): void {
  if (!isE2ETestModeVariableSet(env)) return

  if (env.NODE_ENV === 'production') {
    throw new E2EBypassInProductionError()
  }

  if (!warnedForProcess) {
    warnedForProcess = true
    logger.warn(
      { nodeEnv: env.NODE_ENV },
      'E2E_TEST_MODE=1 is enabled — the e2e auth bypass accepts synthetic tokens for any ' +
        'privyId. This must never reach production.'
    )
  }
}

export function mintE2ETestToken(privyId: string): string {
  return `${E2E_TOKEN_PREFIX}${privyId}`
}

export function e2eTestClaims(token: string): AuthTokenClaims | null {
  if (!isE2ETestModeEnabled()) return null
  if (!token.startsWith(E2E_TOKEN_PREFIX)) return null
  const privyId = token.slice(E2E_TOKEN_PREFIX.length)
  if (!privyId) return null
  return { userId: privyId } as AuthTokenClaims
}
