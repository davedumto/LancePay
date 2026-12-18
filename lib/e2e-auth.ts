import type { AuthTokenClaims } from '@privy-io/server-auth'

// E2E test auth bypass. Active only when E2E_TEST_MODE=1 and never in
// production. Tokens of the form `e2e-test-<privyId>` are accepted as
// verified claims for the user whose `privyId` matches, letting Playwright
// suites exercise authenticated routes without a real Privy session.
//
// This must stay opt-in via env: production builds ignore it entirely.

const E2E_TOKEN_PREFIX = 'e2e-test-'

export function isE2ETestModeEnabled(): boolean {
  return process.env.E2E_TEST_MODE === '1' && process.env.NODE_ENV !== 'production'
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
