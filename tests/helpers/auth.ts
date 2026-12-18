import { vi } from 'vitest'
import { NextRequest } from 'next/server'

/**
 * Shared auth/request factories for route-handler tests.
 *
 * Privy verification is always mocked — tests never talk to Privy. Use:
 *
 * ```ts
 * vi.mock('@/lib/auth', async () => {
 *   const { authModuleMock } = await import('@/tests/helpers/auth')
 *   return authModuleMock()
 * })
 * ```
 *
 * then per-test:
 *
 * ```ts
 * import { verifyAuthToken } from '@/lib/auth'
 * vi.mocked(verifyAuthToken).mockResolvedValue(claims)
 * ```
 */

export const TEST_PRIVY_ID = 'privy-test-user'

export interface TestClaims {
  userId: string
  sessionId?: string
}

export function testClaims(overrides: Partial<TestClaims> = {}): TestClaims {
  return { userId: TEST_PRIVY_ID, sessionId: 'session-test', ...overrides }
}

/** Module shape for `vi.mock('@/lib/auth', ...)`. */
export function authModuleMock(claims: TestClaims | null = testClaims()) {
  return {
    verifyAuthToken: vi.fn(async () => claims),
    verifyAuthTokenForProvisioning: vi.fn(async () => claims),
  }
}

export function bearerHeaders(token = 'test-token'): Record<string, string> {
  return { authorization: `Bearer ${token}` }
}

export interface ApiRequestInit {
  method?: string
  body?: unknown
  token?: string | null
  headers?: Record<string, string>
}

/** Build a NextRequest for route-handler tests. `token: null` sends no auth header. */
export function apiRequest(path: string, init: ApiRequestInit = {}): NextRequest {
  const { method = 'GET', body, token = 'test-token', headers = {} } = init
  const requestHeaders: Record<string, string> = { ...headers }
  if (token !== null) requestHeaders.authorization = `Bearer ${token}`
  if (body !== undefined) requestHeaders['content-type'] = 'application/json'

  return new NextRequest(`http://localhost${path}`, {
    method,
    headers: requestHeaders,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
}

export const adminUser = {
  id: 'user-admin',
  privyId: TEST_PRIVY_ID,
  role: 'admin',
  email: 'admin@test.com',
} as const

export const regularUser = {
  id: 'user-regular',
  privyId: TEST_PRIVY_ID,
  role: 'user',
  email: 'user@test.com',
} as const

/**
 * Wire the standard authenticated-admin happy path onto an existing prisma
 * mock: `verifyAuthToken` resolves claims and `prisma.user.findUnique`
 * resolves `user`. Call inside `beforeEach` after `vi.clearAllMocks()`.
 */
export function stubAuthenticatedUser(
  verifyAuthTokenMock: ReturnType<typeof vi.fn>,
  findUniqueMock: ReturnType<typeof vi.fn>,
  user: unknown = regularUser,
  claims: TestClaims | null = testClaims(),
) {
  verifyAuthTokenMock.mockResolvedValue(claims as never)
  findUniqueMock.mockResolvedValue(user as never)
}
