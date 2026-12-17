import { beforeEach, describe, expect, it, vi } from 'vitest'

const warn = vi.hoisted(() => vi.fn())
vi.mock('@/lib/logger', () => ({ logger: { warn } }))

import { userCalendarDate } from '@/lib/manual-payment-reconciliation'
import { isValidTimeZone, resolveUserTimeZone } from '@/lib/timezone'

// 23:30 UTC is already 00:30 the next day in Lagos (UTC+1).
const LATE_UTC = new Date('2026-01-15T23:30:00Z')
// 23:30 in Lagos.
const LATE_LAGOS = new Date('2026-01-15T22:30:00Z')

describe('userCalendarDate around midnight', () => {
  beforeEach(() => warn.mockClear())

  it('uses the Lagos day for a Lagos user', () => {
    const user = { id: 'lagos', timezone: 'Africa/Lagos' }
    expect(userCalendarDate(LATE_LAGOS, user)).toBe('2026-01-15')
    expect(userCalendarDate(LATE_UTC, user)).toBe('2026-01-16')
    expect(warn).not.toHaveBeenCalled()
  })

  it('uses the UTC day for a UTC user', () => {
    expect(userCalendarDate(LATE_UTC, { id: 'utc', timezone: 'UTC' })).toBe('2026-01-15')
    expect(warn).not.toHaveBeenCalled()
  })

  it('uses the Lagos day for a Nigerian account with no timezone', () => {
    expect(userCalendarDate(LATE_UTC, { id: 'ng', timezone: null, homeCurrency: 'NGN' })).toBe('2026-01-16')
    expect(warn).not.toHaveBeenCalled()
  })

  it('falls back to UTC for an invalid zone and warns once per user', () => {
    const user = { id: 'typo-1', timezone: 'Africa/Lagoss', homeCurrency: 'NGN' }
    expect(userCalendarDate(LATE_UTC, user)).toBe('2026-01-15')
    expect(userCalendarDate(LATE_UTC, user)).toBe('2026-01-15')
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith({ userId: 'typo-1', timezone: 'Africa/Lagoss' }, expect.any(String))

    userCalendarDate(LATE_UTC, { ...user, id: 'typo-2' })
    expect(warn).toHaveBeenCalledTimes(2)
  })
})

describe('resolveUserTimeZone', () => {
  it.each([
    ['a saved zone wins', { timezone: 'Europe/Paris', homeCurrency: 'NGN' }, 'Europe/Paris'],
    ['KYC country NG', { homeCurrency: 'USD', kycApplication: { countryCode: 'ng' } }, 'Africa/Lagos'],
    ['KYC country overrides the NGN default', { homeCurrency: 'NGN', kycApplication: { countryCode: 'US' } }, 'UTC'],
    ['KYC without a country', { homeCurrency: 'NGN', kycApplication: { countryCode: null } }, 'Africa/Lagos'],
    ['neither', { homeCurrency: 'USD', kycApplication: null }, 'UTC'],
  ])('%s', (_name, user, expected) => {
    expect(resolveUserTimeZone(user)).toBe(expected)
  })
})

it('isValidTimeZone accepts zone names only', () => {
  expect(['Africa/Lagos', 'UTC', 'EST'].every(isValidTimeZone)).toBe(true)
  expect(['Africa/Lagoss', '', '+01:00', 'Lagos'].some(isValidTimeZone)).toBe(false)
})
