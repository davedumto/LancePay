import { describe, expect, it } from 'vitest'

import {
  daysOverdueInTimeZone,
  dueDateForUser,
  endOfDayInTimeZone,
  isOverdueForUser,
} from '@/lib/timezone'

describe('endOfDayInTimeZone', () => {
  it('ends the due day at 23:59:59.999 in the owner zone, not server midnight', () => {
    // Africa/Lagos is UTC+1 year round.
    expect(endOfDayInTimeZone('2026-12-25', 'Africa/Lagos').toISOString()).toBe(
      '2026-12-25T22:59:59.999Z',
    )
    expect(endOfDayInTimeZone('2026-12-25', 'UTC').toISOString()).toBe(
      '2026-12-25T23:59:59.999Z',
    )
    // Behind UTC, the due day ends after UTC midnight.
    expect(endOfDayInTimeZone('2026-12-25', 'America/New_York').toISOString()).toBe(
      '2026-12-26T04:59:59.999Z',
    )
  })

  it('uses the calendar day an instant falls on in the zone', () => {
    // 23:30 UTC on 15 Jan is already 16 Jan in Lagos.
    expect(
      endOfDayInTimeZone(new Date('2026-01-15T23:30:00Z'), 'Africa/Lagos').toISOString(),
    ).toBe('2026-01-16T22:59:59.999Z')
  })

  it('falls back to UTC for an unknown zone', () => {
    expect(endOfDayInTimeZone('2026-12-25', 'Africa/Lagoss').toISOString()).toBe(
      '2026-12-25T23:59:59.999Z',
    )
  })
})

describe('end of day across daylight saving (America/New_York)', () => {
  it('spring forward: the 23-hour day still ends at local 23:59:59.999', () => {
    // 7 Mar 2026 is EST (UTC-5); clocks jump forward on 8 Mar, which is EDT (UTC-4).
    expect(endOfDayInTimeZone('2026-03-07', 'America/New_York').toISOString()).toBe(
      '2026-03-08T04:59:59.999Z',
    )
    expect(endOfDayInTimeZone('2026-03-08', 'America/New_York').toISOString()).toBe(
      '2026-03-09T03:59:59.999Z',
    )
  })

  it('fall back: the 25-hour day still ends at local 23:59:59.999', () => {
    // 31 Oct 2026 is EDT (UTC-4); clocks fall back on 1 Nov, which is EST (UTC-5).
    expect(endOfDayInTimeZone('2026-10-31', 'America/New_York').toISOString()).toBe(
      '2026-11-01T03:59:59.999Z',
    )
    expect(endOfDayInTimeZone('2026-11-01', 'America/New_York').toISOString()).toBe(
      '2026-11-02T04:59:59.999Z',
    )
  })
})

describe('dueDateForUser', () => {
  it('uses the saved zone', () => {
    expect(
      dueDateForUser('2026-12-25', { timezone: 'America/New_York', homeCurrency: 'NGN' })
        .toISOString(),
    ).toBe('2026-12-26T04:59:59.999Z')
  })

  it('defaults a Nigerian account with no saved zone to Africa/Lagos', () => {
    expect(
      dueDateForUser('2026-12-25', { timezone: null, homeCurrency: 'NGN' }).toISOString(),
    ).toBe('2026-12-25T22:59:59.999Z')
  })

  it('defaults other accounts with no saved zone to UTC', () => {
    expect(
      dueDateForUser('2026-12-25', { timezone: null, homeCurrency: 'USD' }).toISOString(),
    ).toBe('2026-12-25T23:59:59.999Z')
  })
})

describe('overdue in the owner zone', () => {
  const lagosUser = { timezone: 'Africa/Lagos', homeCurrency: 'NGN' }
  const due = dueDateForUser('2026-12-25', lagosUser)

  it('is not overdue during the due day in the owner zone', () => {
    // 23:00 in Lagos on the due day.
    expect(isOverdueForUser(due, lagosUser, new Date('2026-12-25T22:00:00Z'))).toBe(false)
  })

  it('is overdue once the owner zone day has ended', () => {
    // 00:30 in Lagos the next day, still 25 Dec in UTC.
    expect(isOverdueForUser(due, lagosUser, new Date('2026-12-25T23:30:00Z'))).toBe(true)
  })

  it('counts calendar days across a daylight-saving change', () => {
    const newYork = 'America/New_York'
    const dueBeforeSpringForward = endOfDayInTimeZone('2026-03-07', newYork)
    // 9 Mar in New York is 2 calendar days after 7 Mar, although only
    // 47 hours have passed since the due instant.
    expect(
      daysOverdueInTimeZone(dueBeforeSpringForward, new Date('2026-03-09T12:00:00Z'), newYork),
    ).toBe(2)
    // The due day itself is 0, the day before is negative.
    expect(
      daysOverdueInTimeZone(dueBeforeSpringForward, new Date('2026-03-07T12:00:00Z'), newYork),
    ).toBe(0)
    expect(
      daysOverdueInTimeZone(dueBeforeSpringForward, new Date('2026-03-06T12:00:00Z'), newYork),
    ).toBe(-1)
  })

  it('counts calendar days across the fall-back change', () => {
    const newYork = 'America/New_York'
    const dueBeforeFallBack = endOfDayInTimeZone('2026-10-31', newYork)
    // 2 Nov in New York is 2 calendar days after 31 Oct (49 hours later).
    expect(
      daysOverdueInTimeZone(dueBeforeFallBack, new Date('2026-11-02T12:00:00Z'), newYork),
    ).toBe(2)
  })
})
