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

const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/
const MS_PER_DAY = 86_400_000

/** A saved zone that the runtime does not know falls back to UTC. */
export function validTimeZoneOrUtc(timeZone: string): string {
  return isValidTimeZone(timeZone) ? timeZone : DEFAULT_TIME_ZONE
}

/** Calendar date (YYYY-MM-DD) of an instant in a time zone. */
export function calendarDateInTimeZone(instant: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: validTimeZoneOrUtc(timeZone),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instant)
}

/** Offset of `timeZone` from UTC, in milliseconds, at `instant`. */
function timeZoneOffsetMs(instant: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(instant)
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value)
  const asUtc = Date.UTC(
    value('year'),
    value('month') - 1,
    value('day'),
    value('hour'),
    value('minute'),
    value('second'),
  )
  // formatToParts has no milliseconds; compare whole seconds only.
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000
}

/**
 * The instant a wall-clock time occurs in `timeZone`. The offset is looked up
 * twice so times near a daylight-saving change use the offset in force at the
 * resulting instant, not the one at the first guess.
 */
function zonedTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  millisecond: number,
  timeZone: string,
): Date {
  const wallAsUtc = Date.UTC(year, month - 1, day, hour, minute, second, millisecond)
  let instant = wallAsUtc - timeZoneOffsetMs(new Date(wallAsUtc), timeZone)
  instant = wallAsUtc - timeZoneOffsetMs(new Date(instant), timeZone)
  return new Date(instant)
}

/**
 * End of day (23:59:59.999) in `timeZone` for a due date. A date-only string
 * ("2026-12-25", what the invoice form sends) names that calendar day in the
 * zone; any other value names the calendar day the instant falls on there.
 * This is the moment an invoice due that day becomes overdue, so a client in
 * the owner's zone has the whole day to pay instead of until server midnight.
 */
export function endOfDayInTimeZone(value: string | Date, timeZone: string): Date {
  const zone = validTimeZoneOrUtc(timeZone)
  const dateOnly = typeof value === 'string' ? DATE_ONLY_PATTERN.exec(value.trim()) : null
  const [year, month, day] = dateOnly
    ? [Number(dateOnly[1]), Number(dateOnly[2]), Number(dateOnly[3])]
    : calendarDateInTimeZone(value instanceof Date ? value : new Date(value), zone)
        .split('-')
        .map(Number)
  return zonedTimeToUtc(year, month, day, 23, 59, 59, 999, zone)
}

/** Due instant for an invoice owned by `user`: end of the due day in their zone. */
export function dueDateForUser(value: string | Date, user: TimeZoneUser): Date {
  return endOfDayInTimeZone(value, resolveUserTimeZone(user))
}

/**
 * Whole calendar days `now` is past the due day, counted in `timeZone`:
 * 0 on the due day itself, 1 the next calendar day.
 * Negative when the due day is still ahead. Calendar days, not 24-hour
 * periods, so daylight-saving days of 23 or 25 hours still count as one day.
 */
export function daysOverdueInTimeZone(dueDate: Date, now: Date, timeZone: string): number {
  const zone = validTimeZoneOrUtc(timeZone)
  const dueDay = Date.parse(`${calendarDateInTimeZone(dueDate, zone)}T00:00:00Z`)
  const today = Date.parse(`${calendarDateInTimeZone(now, zone)}T00:00:00Z`)
  return Math.round((today - dueDay) / MS_PER_DAY)
}

/** Whether an invoice due at `dueDate` is overdue for `user` at `now`. */
export function isOverdueForUser(dueDate: Date, user: TimeZoneUser, now: Date = new Date()): boolean {
  return endOfDayInTimeZone(dueDate, resolveUserTimeZone(user)).getTime() < now.getTime()
}
