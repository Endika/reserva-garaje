import { describe, expect, it } from 'vitest';
import { NetworkError, SessionExpiredError } from '../src/application/errors.js';
import { checkIn } from '../src/application/checkIn.js';
import { showStatus } from '../src/application/showStatus.js';
import { watchCancellations } from '../src/application/watchCancellations.js';
import { bookingSlot, zonedMs } from '../src/domain/time.js';
import { makeConfig } from './support/config.js';
import { createFakeIoffice } from './support/fakeIoffice.js';
import { createFakeClock, createMemoryLogger, createRecordingNotifier } from './support/fakes.js';

const DATE = '2026-12-02';
const OTHER_DATE = '2026-12-07';
const USER = 7;
const DAY_MS = 86400000;
const config = makeConfig();

const room = (/** @type {number} */ id) => ({
  id,
  name: `P${id}`,
  floorId: 42,
  typeId: 30,
  sizeLabel: 'Large',
  description: '',
});

/** @param {{rooms?: any[], startMs: number, onSleep?: (n:number)=>void}} options */
function setup({ rooms = [room(1), room(2)], startMs, onSleep }) {
  const clock = createFakeClock(startMs, onSleep);
  const office = createFakeIoffice({ rooms, clock, leadMinutes: config.parking.leadMinutes });
  const notifier = createRecordingNotifier();
  const logger = createMemoryLogger();
  return { clock, office, notifier, logger, deps: { gateway: office.gateway, clock, logger, notifier } };
}

const reserve = (/** @type {ReturnType<typeof setup>} */ s, /** @type {number} */ id, /** @type {number} */ roomId, /** @type {{start:number,end:number}} */ slot, checkedIn = false) =>
  s.office.stored.push({ id, userId: USER, roomId, centerId: 20, start: slot.start, end: slot.end, checkedIn });

describe('showStatus', () => {
  const slot = bookingSlot(DATE, config);

  it('lists the candidates with their free flag', async () => {
    const s = setup({ startMs: slot.opensAt });
    s.office.takeRoom(1, slot);
    const result = await showStatus(s.deps, { config, userId: USER, date: DATE });
    expect(result.already).toBeNull();
    expect(result.candidates.map((c) => [c.name, c.free])).toEqual([
      ['P1', false],
      ['P2', true],
    ]);
    expect(s.logger.lines).toEqual([`${DATE}: 2 candidates, free: P2`]);
  });

  it('lists every free candidate in the log', async () => {
    const s = setup({ rooms: [room(1), room(2), room(3)], startMs: slot.opensAt });
    s.office.takeRoom(2, slot);
    await showStatus(s.deps, { config, userId: USER, date: DATE });
    expect(s.logger.lines).toEqual([`${DATE}: 3 candidates, free: P1, P3`]);
  });

  it('logs none when nothing is free', async () => {
    const s = setup({ rooms: [room(1)], startMs: slot.opensAt });
    s.office.takeRoom(1, slot);
    await showStatus(s.deps, { config, userId: USER, date: DATE });
    expect(s.logger.lines).toEqual([`${DATE}: 1 candidates, free: none`]);
  });

  it('returns the held room without loading candidates', async () => {
    const s = setup({ startMs: slot.opensAt });
    reserve(s, 1, 2, slot);
    const result = await showStatus(s.deps, { config, userId: USER, date: DATE });
    expect(result).toEqual({ already: 'P2', candidates: [] });
    expect(s.logger.lines).toEqual([`Already holding parking P2 on ${DATE}`]);
    expect(s.office.shapesCalls()).toBe(0);
  });
});

describe('checkIn', () => {
  const slot = bookingSlot(DATE, config);
  const startMs = slot.start + 5 * 60000;

  it('checks in only the pending reservation of the day', async () => {
    const s = setup({ startMs });
    reserve(s, 1, 1, slot, true);
    reserve(s, 2, 2, slot);
    reserve(s, 3, 1, bookingSlot('2026-12-03', config));
    const result = await checkIn(s.deps, { config, userId: USER, maxMinutes: 2 });
    expect(result).toEqual({ done: ['P2'], pending: [] });
    expect(s.office.checkInCalls).toEqual([2]);
    expect(s.notifier.sent).toEqual([{ title: 'Check-in done', message: 'P2' }]);
    expect(s.logger.lines).toEqual(['P1 already checked in', 'Checked in P2']);
  });

  it('drops reservations outside the local day even if the gateway returns them', async () => {
    const s = setup({ startMs });
    const midnight = zonedMs(DATE, '00:00', config.timeZone);
    reserve(s, 1, 1, { start: midnight - 3600000, end: midnight });
    reserve(s, 2, 2, { start: midnight + DAY_MS, end: midnight + DAY_MS + 3600000 });
    reserve(s, 3, 1, slot);
    const original = s.office.gateway.reservations;
    s.office.gateway.reservations = (userId) => original(userId, 0, Number.MAX_SAFE_INTEGER);
    const result = await checkIn(s.deps, { config, userId: USER, maxMinutes: 2 });
    expect(result).toEqual({ done: ['P1'], pending: [] });
    expect(s.office.checkInCalls).toEqual([3]);
  });

  it('joins several checked-in rooms in the notification', async () => {
    const s = setup({ startMs });
    reserve(s, 1, 1, slot);
    reserve(s, 2, 2, slot);
    await checkIn(s.deps, { config, userId: USER, maxMinutes: 2 });
    expect(s.notifier.sent).toEqual([{ title: 'Check-in done', message: 'P1, P2' }]);
  });

  it('queries the whole local day', async () => {
    const s = setup({ startMs });
    await checkIn(s.deps, { config, userId: USER, maxMinutes: 2 });
    const from = zonedMs(DATE, '00:00', config.timeZone);
    expect(s.office.reservationQueries).toEqual([{ from, to: from + DAY_MS }]);
  });

  it('says so and stays silent when there is nothing today', async () => {
    const s = setup({ startMs });
    const result = await checkIn(s.deps, { config, userId: USER, maxMinutes: 2 });
    expect(result).toEqual({ done: [], pending: [] });
    expect(s.logger.lines).toEqual(['No reservations today']);
    expect(s.notifier.sent).toEqual([]);
  });

  it('retries every minute until the check-in is accepted', async () => {
    const s = setup({ startMs });
    reserve(s, 1, 1, slot);
    s.office.refuseCheckInUntil(startMs + 180000);
    const result = await checkIn(s.deps, { config, userId: USER, maxMinutes: 10 });
    expect(result).toEqual({ done: ['P1'], pending: [] });
    expect(s.office.checkInCalls).toEqual([1, 1, 1, 1]);
    expect(s.logger.lines).toEqual([
      'Check-in of P1 refused: reservations.error.Too_Early',
      'Check-in of P1 refused: reservations.error.Too_Early',
      'Check-in of P1 refused: reservations.error.Too_Early',
      'Checked in P1',
    ]);
    expect(s.clock.now()).toBe(startMs + 180000);
    expect(s.notifier.sent).toEqual([{ title: 'Check-in done', message: 'P1' }]);
  });

  it('gives up after maxMinutes and reports both outcomes', async () => {
    const s = setup({ startMs });
    reserve(s, 1, 1, slot);
    reserve(s, 2, 2, slot);
    s.office.refuseCheckInUntil(startMs + 3600000);
    const result = await checkIn(s.deps, { config, userId: USER, maxMinutes: 2 });
    expect(result).toEqual({ done: [], pending: ['P1', 'P2'] });
    expect(s.office.checkInCalls).toEqual([1, 2, 1, 2]);
    expect(s.clock.now()).toBe(startMs + 120000);
    expect(s.notifier.sent).toEqual([{ title: 'Check-in failed', message: 'P1, P2' }]);
  });

  it('notifies failure then success when only one reservation gets through', async () => {
    const s = setup({ startMs });
    reserve(s, 1, 1, slot);
    reserve(s, 2, 2, slot);
    const original = s.office.gateway.checkIn;
    s.office.gateway.checkIn = async (id) => (id === 1 ? { ok: false, code: 'nope' } : original(id));
    const result = await checkIn(s.deps, { config, userId: USER, maxMinutes: 1 });
    expect(result).toEqual({ done: ['P2'], pending: ['P1'] });
    expect(s.notifier.sent).toEqual([
      { title: 'Check-in failed', message: 'P1' },
      { title: 'Check-in done', message: 'P2' },
    ]);
  });

  it('keeps going after a network error', async () => {
    const s = setup({ startMs });
    reserve(s, 1, 1, slot);
    let calls = 0;
    const original = s.office.gateway.checkIn;
    s.office.gateway.checkIn = async (id) => {
      if (calls++ === 0) throw new NetworkError('reset');
      return original(id);
    };
    const result = await checkIn(s.deps, { config, userId: USER, maxMinutes: 5 });
    expect(result).toEqual({ done: ['P1'], pending: [] });
    expect(s.clock.now()).toBe(startMs + 60000);
    expect(s.logger.lines).toEqual(['Network error checking in P1', 'Checked in P1']);
  });

  it('does not swallow other errors', async () => {
    const s = setup({ startMs });
    reserve(s, 1, 1, slot);
    s.office.gateway.checkIn = async () => {
      throw new SessionExpiredError('expired');
    };
    await expect(checkIn(s.deps, { config, userId: USER, maxMinutes: 5 })).rejects.toBeInstanceOf(SessionExpiredError);
  });
});

describe('watchCancellations', () => {
  const slot = bookingSlot(DATE, config);
  const otherSlot = bookingSlot(OTHER_DATE, config);
  const base = { config, userId: USER, everySeconds: 30, dryRun: false, stopAt: null };

  it('books a freed room in round 3 of a single-day watch, querying only that day', async () => {
    const s = setup({
      rooms: [room(1)],
      startMs: slot.opensAt + 3600000,
      onSleep: (n) => {
        if (n === 2) s.office.freeRoom(1, slot);
      },
    });
    const startMs = s.clock.now();
    s.office.takeRoom(1, slot);
    const result = await watchCancellations(s.deps, { ...base, date: DATE });
    expect(result).toEqual({ booked: [`${DATE} P1`] });
    expect(s.clock.now()).toBe(startMs + 60000);
    expect(s.notifier.sent).toEqual([{ title: 'Parking space booked', message: `P1 on ${DATE} 08:45-16:00` }]);
    expect(s.office.reserveCalls.get(1)).toBe(1);
    expect(s.office.stored.map((r) => [r.start, r.end])).toEqual([[slot.start, slot.end]]);
    for (const q of s.office.reservationQueries) {
      expect(q.from).toBeGreaterThanOrEqual(slot.start - DAY_MS);
      expect(q.to).toBeLessThanOrEqual(slot.end + DAY_MS);
    }
    expect(s.logger.lines.filter((l) => l === `${DATE}: 0 free`)).toHaveLength(2);
    expect(s.logger.lines).toContain(`${DATE}: 1 free (P1)`);
  });

  it('books each open day without an explicit date', async () => {
    const startMs = zonedMs('2026-12-01', '09:00', config.timeZone);
    const s = setup({ startMs });
    const result = await watchCancellations(s.deps, { ...base, date: null, stopAt: startMs + 1000 });
    expect(result).toEqual({ booked: [`${DATE} P1`, `${OTHER_DATE} P1`] });
    expect(s.office.stored.map((r) => r.start)).toEqual([slot.start, otherSlot.start]);
    expect(s.notifier.sent.map((n) => n.message)).toEqual([
      `P1 on ${DATE} 08:45-16:00`,
      `P1 on ${OTHER_DATE} 08:45-16:00`,
    ]);
  });

  it('skips a day already held and keeps watching until stopAt', async () => {
    const startMs = zonedMs('2026-12-01', '09:00', config.timeZone);
    const s = setup({ startMs });
    reserve(s, 1, 2, slot);
    const result = await watchCancellations(s.deps, { ...base, date: null, stopAt: startMs + 90000 });
    expect(result).toEqual({ booked: [`${OTHER_DATE} P1`] });
    expect(s.office.stored).toHaveLength(2);
    expect(s.clock.now()).toBe(startMs + 90000);
    expect(s.office.reserveCalls.get(1)).toBe(1);
  });

  it('does not stop before stopAt and does not start after it', async () => {
    const startMs = zonedMs('2026-12-01', '09:00', config.timeZone);
    const s = setup({ rooms: [], startMs });
    await watchCancellations(s.deps, { ...base, date: null, stopAt: startMs + 75000 });
    expect(s.clock.now()).toBe(startMs + 90000);
    const late = setup({ startMs });
    const result = await watchCancellations(late.deps, { ...base, date: null, stopAt: startMs });
    expect(result).toEqual({ booked: [] });
    expect(late.office.reservationQueries).toEqual([]);
  });

  it('ends a single-day watch when the slot starts with nothing booked', async () => {
    const s = setup({
      rooms: [room(1)],
      startMs: slot.start - 45000,
    });
    s.office.takeRoom(1, slot);
    const result = await watchCancellations(s.deps, { ...base, date: DATE });
    expect(result).toEqual({ booked: [] });
    expect(s.clock.now()).toBe(slot.start + 15000);
    expect(s.office.reserveCalls.size).toBe(0);
    expect(s.notifier.sent).toEqual([]);
  });

  it('lists several free rooms in the watch log', async () => {
    const s = setup({ startMs: slot.opensAt, rooms: [room(1), room(2)] });
    await watchCancellations(s.deps, { ...base, date: DATE, dryRun: true });
    expect(s.logger.lines[0]).toBe(`${DATE}: 2 free (P1, P2)`);
  });

  it('ends a single-day watch at the exact start instant', async () => {
    const s = setup({ startMs: slot.start });
    const result = await watchCancellations(s.deps, { ...base, date: DATE });
    expect(result).toEqual({ booked: [] });
    expect(s.office.reservationQueries).toEqual([]);
  });

  it('starts watching at the exact instant the window opens', async () => {
    const s = setup({ startMs: slot.opensAt });
    const result = await watchCancellations(s.deps, { ...base, date: DATE });
    expect(result).toEqual({ booked: [`${DATE} P1`] });
    expect(s.clock.now()).toBe(slot.opensAt);
  });

  it('waits for a single-day window that is not open yet', async () => {
    const startMs = slot.opensAt - 100000;
    const s = setup({ startMs });
    const result = await watchCancellations(s.deps, { ...base, date: DATE, stopAt: startMs + 90000 });
    expect(result).toEqual({ booked: [] });
    expect(s.clock.now()).toBe(startMs + 90000);
    expect(s.office.reservationQueries).toEqual([]);
    expect(s.office.reserveCalls.size).toBe(0);
  });

  it('ends a single-day watch when the day is already held', async () => {
    const s = setup({ startMs: slot.opensAt + 1000 });
    reserve(s, 1, 2, slot);
    const result = await watchCancellations(s.deps, { ...base, date: DATE });
    expect(result).toEqual({ booked: [] });
    expect(s.logger.lines).toEqual([`Already holding parking P2 on ${DATE}`]);
    expect(s.office.reserveCalls.size).toBe(0);
  });

  it('counts a dry-run booking without reserving or notifying', async () => {
    const s = setup({ startMs: slot.opensAt + 1000 });
    const result = await watchCancellations(s.deps, { ...base, date: DATE, dryRun: true });
    expect(result).toEqual({ booked: [`${DATE} P1`] });
    expect(s.office.stored).toEqual([]);
    expect(s.notifier.sent).toEqual([]);
  });

  it('abandons the round on a network error and keeps watching', async () => {
    const s = setup({ startMs: slot.opensAt + 1000 });
    s.office.failNextCalls(1, () => new NetworkError('reset'));
    const result = await watchCancellations(s.deps, { ...base, date: DATE });
    expect(result).toEqual({ booked: [`${DATE} P1`] });
    expect(s.logger.lines).toContain('Network error; retrying next round: reset');
    expect(s.clock.now()).toBe(slot.opensAt + 1000 + 30000);
  });

  it('notifies once and rethrows when the session expires in round 2', async () => {
    const s = setup({
      rooms: [room(1)],
      startMs: slot.opensAt + 1000,
      onSleep: (n) => {
        if (n === 1) s.office.failNextCalls(1, () => new SessionExpiredError('expired'));
      },
    });
    s.office.takeRoom(1, slot);
    const startMs = s.clock.now();
    await expect(watchCancellations(s.deps, { ...base, date: DATE })).rejects.toBeInstanceOf(SessionExpiredError);
    expect(s.notifier.sent).toEqual([
      { title: 'Session expired', message: 'Run garaje --login and start the watch again' },
    ]);
    expect(s.clock.now()).toBe(startMs + 30000);
  });

  it('does not report other errors as an expired session', async () => {
    const s = setup({ startMs: slot.opensAt + 1000 });
    s.office.failNextCalls(1, () => new Error('boom'));
    await expect(watchCancellations(s.deps, { ...base, date: DATE })).rejects.toThrow('boom');
    expect(s.notifier.sent).toEqual([]);
  });
});
