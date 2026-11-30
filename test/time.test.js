import { describe, expect, test } from 'vitest';
import { bookingSlot, formatLocal, nextTargetDate, openDates, ymd, zonedMs } from '../src/domain/time.js';
import { makeConfig } from './support/config.js';

const MADRID = 'Europe/Madrid';
const cfg = makeConfig();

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
    expect(zonedMs(date, hhmm, zone)).toBe(expected);
  });
});

test('ymd gives the calendar date in the zone', () => {
  expect(ymd(Date.UTC(2026, 11, 8, 23, 30), MADRID)).toBe('2026-12-09');
  expect(ymd(Date.UTC(2026, 11, 8, 23, 30), 'UTC')).toBe('2026-12-08');
});

test('formatLocal renders a short weekday and local time', () => {
  expect(formatLocal(Date.UTC(2026, 11, 9, 7, 45), MADRID)).toBe('Wed 09/12, 08:45:00');
});

test('bookingSlot derives start, end and opening instant', () => {
  expect(bookingSlot('2026-12-09', cfg)).toEqual({
    start: Date.UTC(2026, 11, 9, 7, 45),
    end: Date.UTC(2026, 11, 9, 15, 0),
    opensAt: Date.UTC(2026, 11, 3, 7, 45),
  });
});

describe('nextTargetDate', () => {
  test.each([
    ['before the first slot opens', Date.UTC(2026, 10, 30, 9, 0), '2026-12-07'],
    ['opened 15 minutes ago', Date.UTC(2026, 11, 1, 8, 0), '2026-12-07'],
    ['opened 24 h 15 min ago', Date.UTC(2026, 11, 2, 8, 0), '2026-12-09'],
    ['opened exactly 24 h ago', Date.UTC(2026, 11, 2, 7, 45), '2026-12-09'],
  ])('%s', (_name, now, expected) => {
    expect(nextTargetDate(now, cfg)).toBe(expected);
  });

  test('throws when no weekday falls within the horizon', () => {
    const lead = makeConfig({ parking: { ...cfg.parking, leadMinutes: 60 * 24 * 40 } });
    expect(() => nextTargetDate(Date.UTC(2026, 10, 30, 9, 0), lead)).toThrow('No target date found');
  });

  test('counts weekdays in the configured zone, not UTC', () => {
    const tokyo = makeConfig({ timeZone: 'Asia/Tokyo', weekdays: [2], parking: { ...cfg.parking, leadMinutes: 60 } });
    // 2026-11-30 20:00Z is already Tuesday 2026-12-01 in Tokyo.
    expect(nextTargetDate(Date.UTC(2026, 10, 30, 20, 0), tokyo)).toBe('2026-12-01');
  });
});

describe('openDates', () => {
  test.each([
    ['both slots open', Date.UTC(2026, 10, 30, 7, 0), ['2026-11-30', '2026-12-02']],
    ['Monday slot already started', Date.UTC(2026, 10, 30, 8, 0), ['2026-12-02']],
    ['opening instant is inclusive', Date.UTC(2026, 10, 26, 7, 45), ['2026-11-30', '2026-12-02']],
    ['start instant is exclusive', Date.UTC(2026, 10, 30, 7, 45), ['2026-12-02']],
    ['later slot not yet open', Date.UTC(2026, 10, 18, 8, 0), ['2026-11-23']],
  ])('%s', (_name, now, expected) => {
    expect(openDates(now, cfg)).toEqual(expected);
  });

  test('looks no further than eight days ahead', () => {
    const wide = makeConfig({ weekdays: [0, 1, 2, 3, 4, 5, 6], parking: { ...cfg.parking, leadMinutes: 60 * 24 * 30 } });
    expect(openDates(Date.UTC(2026, 10, 30, 0, 0), wide)).toHaveLength(8);
  });
});
