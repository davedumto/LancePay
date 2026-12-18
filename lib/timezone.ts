import type { Prisma } from '@prisma/client'

export const NIGERIA_TIME_ZONE = 'Africa/Lagos'
export const DEFAULT_TIME_ZONE = 'UTC'

/**
 * Whether `value` names a time zone the runtime knows, e.g. "Africa/Lagos".
 * Fixed offsets such as "+01:00" are accepted by Intl but are not zone names.
 */
export function isValidTimeZone(value: string): boolean {
  if (!/^[A-Za-z]/.test(value)) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value })
    return true
  } catch {
    return false
  }
}

/** The User fields needed to resolve a time zone. */
export const timeZoneUserSelect = {
  timezone: true,
  homeCurrency: true,
  kycApplication: { select: { countryCode: true } },
} satisfies Prisma.UserSelect

export interface TimeZoneUser {
  timezone?: string | null
  homeCurrency?: string | null
  kycApplication?: { countryCode: string | null } | null
}

/**
 * The KYC country decides when there is one. Otherwise the account counts as
 * Nigerian when its home currency is NGN, which is also the schema default.
 */
export function isNigerianAccount(user: TimeZoneUser): boolean {
  const country = user.kycApplication?.countryCode?.trim()
  if (country) return country.toUpperCase() === 'NG'
  return user.homeCurrency?.trim().toUpperCase() === 'NGN'
}

/**
 * The user's saved zone, or a default when none is set: Africa/Lagos for
 * Nigerian accounts, UTC for everyone else. A saved value is returned as is,
 * even if it is not a valid zone, so callers can report it.
 */
export function resolveUserTimeZone(user: TimeZoneUser): string {
  const saved = user.timezone?.trim()
  if (saved) return saved
  return isNigerianAccount(user) ? NIGERIA_TIME_ZONE : DEFAULT_TIME_ZONE
}
