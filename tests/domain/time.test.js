import { describe, expect, test } from 'vitest'
import {
  bookingSlot,
  formatLocal,
  nextTargetDate,
  openDates,
  ymd,
  zonedMs,
} from '../../src/domain/time.js'
import { makeConfig } from '../support/config.js'

const MADRID = 'Europe/Madrid'
const cfg = makeConfig()

describe('zonedMs', () => {
  test.each([
    ['winter', '2026-12-09', '08:45', Date.UTC(2026, 11, 9, 7, 45)],
    ['summer', '2026-07-01', '08:45', Date.UTC(2026, 6, 1, 6, 45)],
    ['DST change day', '2026-03-29', '08:45', Date.UTC(2026, 2, 29, 6, 45)],
    ['just after midnight on DST change day', '2026-03-29', '01:30', Date.UTC(2026, 2, 29, 0, 30)],
    ['inside the spring-forward gap', '2026-03-29', '02:30', Date.UTC(2026, 2, 29, 1, 30)],
    ['day before DST change', '2026-03-28', '23:30', Date.UTC(2026, 2, 28, 22, 30)],
    ['zone west of UTC', '2026-12-09', '08:45', Date.UTC(2026, 11, 9, 13, 45), 'America/New_York'],
  ])('%s', (_name, date, hhmm, expected, zone = MADRID) => {
    expect(zonedMs(date, hhmm, zone)).toBe(expected)
  })
})

test('ymd gives the calendar date in the zone', () => {
  expect(ymd(Date.UTC(2026, 11, 8, 23, 30), MADRID)).toBe('2026-12-09')
  expect(ymd(Date.UTC(2026, 11, 8, 23, 30), 'UTC')).toBe('2026-12-08')
})

test('formatLocal renders a short weekday and local time', () => {
  expect(formatLocal(Date.UTC(2026, 11, 9, 7, 45), MADRID)).toBe('Wed 09/12, 08:45:00')
})

test('bookingSlot derives start, end and opening instant', () => {
  expect(bookingSlot('2026-12-09', cfg)).toEqual({
    start: Date.UTC(2026, 11, 9, 7, 45),
    end: Date.UTC(2026, 11, 9, 15, 0),
    opensAt: Date.UTC(2026, 11, 3, 7, 45),
  })
})

describe('nextTargetDate', () => {
  test.each([
    ['before the first slot opens', Date.UTC(2026, 10, 30, 9, 0), '2026-12-07'],
    ['opened 15 minutes ago', Date.UTC(2026, 11, 1, 8, 0), '2026-12-07'],
    ['opened 24 h 15 min ago', Date.UTC(2026, 11, 2, 8, 0), '2026-12-09'],
    ['opened exactly 24 h ago', Date.UTC(2026, 11, 2, 7, 45), '2026-12-09'],
  ])('%s', (_name, now, expected) => {
    expect(nextTargetDate(now, cfg)).toBe(expected)
  })

  test('throws when no weekday is configured', () => {
    expect(() =>
      nextTargetDate(Date.UTC(2026, 10, 30, 9, 0), makeConfig({ weekdays: [] })),
    ).toThrow('No target date found')
  })

  test.each([
    ['14-day lead', 14, '2026-12-14'],
    ['30-day lead', 30, '2026-12-30'],
  ])('finds the first target for a %s', (_name, days, expected) => {
    const lead = makeConfig({ parking: { ...cfg.parking, leadMinutes: days * 1440 } })
    expect(nextTargetDate(Date.UTC(2026, 10, 30, 9, 0), lead)).toBe(expected)
  })

  test.each([
    ['a whole number of days', 1440, '2026-12-01'],
    ['a part of a day rounds up', 1441, '2026-12-01'],
    ['the furthest weekday', 1440 * 6, '2026-12-12'],
  ])('scans far enough for %s', (_name, leadMinutes, expected) => {
    const only = makeConfig({
      weekdays: [new Date(expected + 'T12:00:00Z').getUTCDay()],
      parking: { ...cfg.parking, leadMinutes },
    })
    expect(nextTargetDate(Date.UTC(2026, 10, 30, 9, 0), only)).toBe(expected)
  })

  test('counts weekdays in the configured zone, not UTC', () => {
    const tokyo = makeConfig({
      timeZone: 'Asia/Tokyo',
      weekdays: [2],
      parking: { ...cfg.parking, leadMinutes: 60 },
    })
    // 2026-11-30 20:00Z is already Tuesday 2026-12-01 in Tokyo.
    expect(nextTargetDate(Date.UTC(2026, 10, 30, 20, 0), tokyo)).toBe('2026-12-01')
  })
})

describe('openDates', () => {
  test.each([
    ['both slots open', Date.UTC(2026, 10, 30, 7, 0), ['2026-11-30', '2026-12-02']],
    ['Monday slot already started', Date.UTC(2026, 10, 30, 8, 0), ['2026-12-02']],
    ['opening instant is inclusive', Date.UTC(2026, 10, 26, 7, 45), ['2026-11-30', '2026-12-02']],
    ['start instant is exclusive', Date.UTC(2026, 10, 30, 7, 45), ['2026-12-02']],
    ['later slot not yet open', Date.UTC(2026, 10, 18, 8, 0), ['2026-11-23']],
  ])('%s', (_name, now, expected) => {
    expect(openDates(now, cfg)).toEqual(expected)
  })

  test.each([
    [14, '2026-12-13'],
    [30, '2026-12-29'],
  ])('lists every open day for a %i-day lead', (days, last) => {
    const wide = makeConfig({
      weekdays: [0, 1, 2, 3, 4, 5, 6],
      parking: { ...cfg.parking, leadMinutes: days * 1440 },
    })
    const dates = openDates(Date.UTC(2026, 10, 30, 0, 0), wide)
    expect(dates).toHaveLength(days)
    expect(dates[0]).toBe('2026-11-30')
    expect(dates.at(-1)).toBe(last)
  })

  test('a part of a day in the lead still reaches the last open day', () => {
    const wide = makeConfig({
      weekdays: [0, 1, 2, 3, 4, 5, 6],
      parking: { ...cfg.parking, leadMinutes: 1440 * 2 + 1 },
    })
    expect(openDates(Date.UTC(2026, 10, 30, 12, 0), wide)).toEqual(['2026-12-01', '2026-12-02'])
  })

  test('does not skip the Sunday of a spring-forward night', () => {
    const sunday = makeConfig({ weekdays: [0] })
    // 23:30 in Madrid on Saturday 2027-03-27: 24 h later is already Monday.
    expect(openDates(Date.UTC(2027, 2, 27, 22, 30), sunday)).toEqual(['2027-03-28'])
  })
})
