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

/**
 * @param {{
 *   rooms?: any[], startMs: number, onSleep?: (n:number)=>void, onRoomsCall?: () => void,
 *   unfilteredReservations?: boolean, notifier?: import('../src/application/ports.js').Notifier,
 * }} options
 */
function setup({ rooms = [room(1), room(2)], startMs, onSleep, onRoomsCall, unfilteredReservations, notifier: custom }) {
  const clock = createFakeClock(startMs, onSleep);
  const office = createFakeIoffice({ rooms, clock, leadMinutes: config.parking.leadMinutes, onRoomsCall, unfilteredReservations });
  const recorder = createRecordingNotifier();
  const notifier = custom ?? recorder;
  const logger = createMemoryLogger();
  return { clock, office, notifier: recorder, logger, deps: { gateway: office.gateway, clock, logger, notifier } };
}

const reserve = (/** @type {ReturnType<typeof setup>} */ s, /** @type {number} */ id, /** @type {number} */ roomId, /** @type {{start:number,end:number}} */ slot, checkedIn = false) =>
  s.office.stored.push({ id, userId: USER, roomId, centerId: 20, start: slot.start, end: slot.end, checkedIn });

describe('showStatus', () => {
  const slot = bookingSlot(DATE, config);

  it.each([
    { taken: [1], rooms: [1, 2], flags: [['P1', false], ['P2', true]], log: '2 candidates, free: P2' },
    { taken: [2], rooms: [1, 2, 3], flags: [['P1', true], ['P2', false], ['P3', true]], log: '3 candidates, free: P1, P3' },
    { taken: [1], rooms: [1], flags: [['P1', false]], log: '1 candidates, free: none' },
  ])('lists candidates with free flags and logs them ($log)', async ({ taken, rooms, flags, log }) => {
    const s = setup({ rooms: rooms.map(room), startMs: slot.opensAt });
    for (const id of taken) s.office.takeRoom(id, slot);
    const result = await showStatus(s.deps, { config, userId: USER, date: DATE });
    expect(result.already).toBeNull();
    expect(result.candidates.map((c) => [c.name, c.free])).toEqual(flags);
    expect(s.logger.lines).toEqual([`${DATE}: ${log}`]);
  });

  it('returns the held room without loading candidates', async () => {
    const s = setup({ startMs: slot.opensAt });
    reserve(s, 1, 2, slot);
    const result = await showStatus(s.deps, { config, userId: USER, date: DATE });
    expect(result).toEqual({ already: 'P2', candidates: [] });
    expect(s.logger.lines).toEqual([`Already holding parking P2 on ${DATE}`]);
    expect(s.office.roomsCalls()).toBe(0);
  });
});

describe('checkIn', () => {
  const slot = bookingSlot(DATE, config);
  const startMs = slot.start + 5 * 60000;
  const input = (maxMinutes = 2) => ({ config, userId: USER, maxMinutes });

  it('checks in only the pending reservation of the day', async () => {
    const s = setup({ startMs });
    reserve(s, 1, 1, slot, true);
    reserve(s, 2, 2, slot);
    reserve(s, 3, 1, bookingSlot('2026-12-03', config));
    const result = await checkIn(s.deps, input());
    expect(result).toEqual({ done: ['P2'], pending: [] });
    expect(s.office.checkInCalls).toEqual([2]);
    expect(s.notifier.sent).toEqual([{ title: 'Check-in done', message: 'P2' }]);
    expect(s.logger.lines).toEqual(['P1 already checked in', 'Checked in P2']);
  });

  it('joins several checked-in rooms in the notification', async () => {
    const s = setup({ startMs });
    reserve(s, 1, 1, slot);
    reserve(s, 2, 2, slot);
    await checkIn(s.deps, input());
    expect(s.notifier.sent).toEqual([{ title: 'Check-in done', message: 'P1, P2' }]);
  });

  it('drops reservations outside the local day even if the gateway returns them', async () => {
    const s = setup({ startMs, unfilteredReservations: true });
    const midnight = zonedMs(DATE, '00:00', config.timeZone);
    reserve(s, 1, 1, { start: midnight - 3600000, end: midnight });
    reserve(s, 2, 2, { start: midnight + DAY_MS, end: midnight + DAY_MS + 3600000 });
    reserve(s, 3, 1, slot);
    const result = await checkIn(s.deps, input());
    expect(result).toEqual({ done: ['P1'], pending: [] });
    expect(s.office.checkInCalls).toEqual([3]);
  });

  it.each([
    { name: '25-hour day finds a late-evening reservation', day: '2026-10-25', slot: ['23:10', '23:50'], found: true },
    { name: '23-hour day leaves out the next day just after midnight', day: '2027-03-28', slot: ['00:10', '00:50'], found: false, next: true },
  ])('uses the real local day length on a DST change: $name', async ({ day, slot: [from, to], found, next }) => {
    const target = next ? '2027-03-29' : day;
    const s = setup({ startMs: zonedMs(day, '12:00', config.timeZone) });
    reserve(s, 1, 1, { start: zonedMs(target, /** @type {string} */ (from), config.timeZone), end: zonedMs(target, /** @type {string} */ (to), config.timeZone) });
    const result = await checkIn(s.deps, input());
    expect(result.done).toEqual(found ? ['P1'] : []);
  });

  it('queries the whole local day', async () => {
    const s = setup({ startMs });
    await checkIn(s.deps, input());
    const from = zonedMs(DATE, '00:00', config.timeZone);
    expect(s.office.reservationQueries).toEqual([{ from, to: from + DAY_MS }]);
  });

  it('says so and stays silent when there is nothing today', async () => {
    const s = setup({ startMs });
    const result = await checkIn(s.deps, input());
    expect(result).toEqual({ done: [], pending: [] });
    expect(s.logger.lines).toEqual(['No reservations today']);
    expect(s.notifier.sent).toEqual([]);
  });

  it('retries every minute until the check-in is accepted', async () => {
    const s = setup({ startMs });
    reserve(s, 1, 1, slot);
    s.office.refuseCheckInUntil(startMs + 180000);
    const result = await checkIn(s.deps, input(10));
    expect(result).toEqual({ done: ['P1'], pending: [] });
    expect(s.office.checkInCalls).toEqual([1, 1, 1, 1]);
    expect(s.clock.now()).toBe(startMs + 180000);
    expect(s.logger.lines).toEqual([
      'Check-in of P1 refused: reservations.error.Too_Early',
      'Check-in of P1 refused: reservations.error.Too_Early',
      'Check-in of P1 refused: reservations.error.Too_Early',
      'Checked in P1',
    ]);
    expect(s.notifier.sent).toEqual([{ title: 'Check-in done', message: 'P1' }]);
  });

  it('gives up at maxMinutes without a wasted last wait', async () => {
    const s = setup({ startMs });
    reserve(s, 1, 1, slot);
    reserve(s, 2, 2, slot);
    s.office.refuseCheckInUntil(startMs + 3600000);
    const result = await checkIn(s.deps, input());
    expect(result).toEqual({ done: [], pending: ['P1', 'P2'] });
    expect(s.office.checkInCalls).toEqual([1, 2, 1, 2]);
    expect(s.clock.now()).toBe(startMs + 60000);
    expect(s.notifier.sent).toEqual([{ title: 'Check-in failed', message: 'P1, P2' }]);
  });

  it('makes no attempt when maxMinutes is zero', async () => {
    const s = setup({ startMs });
    reserve(s, 1, 1, slot);
    const result = await checkIn(s.deps, input(0));
    expect(result).toEqual({ done: [], pending: ['P1'] });
    expect(s.office.checkInCalls).toEqual([]);
  });

  it('notifies failure then success when only one reservation gets through', async () => {
    const s = setup({ startMs });
    reserve(s, 1, 1, slot);
    reserve(s, 2, 2, slot);
    s.office.refuseCheckInUntil(startMs + 3600000, [1]);
    const result = await checkIn(s.deps, input(1));
    expect(result).toEqual({ done: ['P2'], pending: ['P1'] });
    expect(s.notifier.sent).toEqual([
      { title: 'Check-in failed', message: 'P1' },
      { title: 'Check-in done', message: 'P2' },
    ]);
  });

  it('keeps going after a network error', async () => {
    const s = setup({ startMs });
    reserve(s, 1, 1, slot);
    s.office.failNextCalls(1, () => new NetworkError('reset'), 'checkIn');
    const result = await checkIn(s.deps, input(5));
    expect(result).toEqual({ done: ['P1'], pending: [] });
    expect(s.clock.now()).toBe(startMs + 60000);
    expect(s.logger.lines).toEqual(['Network error checking in P1', 'Checked in P1']);
  });

  it('does not swallow other errors', async () => {
    const s = setup({ startMs });
    reserve(s, 1, 1, slot);
    s.office.failNextCalls(1, () => new SessionExpiredError('expired'), 'checkIn');
    await expect(checkIn(s.deps, input(5))).rejects.toBeInstanceOf(SessionExpiredError);
  });
});

describe('watchCancellations', () => {
  const slot = bookingSlot(DATE, config);
  const otherSlot = bookingSlot(OTHER_DATE, config);
  const base = { config, userId: USER, everySeconds: 30, dryRun: false, stopAt: null };
  const bothOpen = zonedMs('2026-12-01', '09:00', config.timeZone);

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
    expect(result).toEqual({ booked: [`${DATE} P1`], held: false });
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
    const s = setup({ startMs: bothOpen });
    const result = await watchCancellations(s.deps, { ...base, date: null, stopAt: bothOpen + 1000 });
    expect(result).toEqual({ booked: [`${DATE} P1`, `${OTHER_DATE} P1`], held: false });
    expect(s.office.stored.map((r) => r.start)).toEqual([slot.start, otherSlot.start]);
    expect(s.notifier.sent.map((n) => n.message)).toEqual([
      `P1 on ${DATE} 08:45-16:00`,
      `P1 on ${OTHER_DATE} 08:45-16:00`,
    ]);
  });

  it('keeps watching when a listed day starts under the round', async () => {
    let jumped = false;
    const s = setup({
      startMs: bothOpen,
      onRoomsCall: () => {
        if (jumped) return;
        jumped = true;
        s.clock.advance(otherSlot.start + 300000 - s.clock.now());
      },
    });
    const result = await watchCancellations(s.deps, { ...base, date: null, stopAt: otherSlot.start + 3600000 });
    expect(result.booked).toEqual([`${DATE} P1`, '2026-12-09 P1']);
  });

  it('skips a day already held and keeps watching until stopAt', async () => {
    const s = setup({ startMs: bothOpen });
    reserve(s, 1, 2, slot);
    const result = await watchCancellations(s.deps, { ...base, date: null, stopAt: bothOpen + 90000 });
    expect(result).toEqual({ booked: [`${OTHER_DATE} P1`], held: false });
    expect(s.office.stored).toHaveLength(2);
    expect(s.clock.now()).toBe(bothOpen + 90000);
    expect(s.office.reserveCalls.get(1)).toBe(1);
  });

  it('does not stop before stopAt and does not start after it', async () => {
    const s = setup({ rooms: [], startMs: bothOpen });
    await watchCancellations(s.deps, { ...base, date: null, stopAt: bothOpen + 75000 });
    expect(s.clock.now()).toBe(bothOpen + 90000);
    const late = setup({ startMs: bothOpen });
    const result = await watchCancellations(late.deps, { ...base, date: null, stopAt: bothOpen });
    expect(result).toEqual({ booked: [], held: false });
    expect(late.office.reservationQueries).toEqual([]);
  });

  it('ends a single-day watch when the slot starts with nothing booked', async () => {
    const s = setup({ rooms: [room(1)], startMs: slot.start - 45000 });
    s.office.takeRoom(1, slot);
    const result = await watchCancellations(s.deps, { ...base, date: DATE });
    expect(result).toEqual({ booked: [], held: false });
    expect(s.clock.now()).toBe(slot.start + 15000);
    expect(s.office.reserveCalls.size).toBe(0);
    expect(s.notifier.sent).toEqual([]);
  });

  it('ends a single-day watch at the exact start instant', async () => {
    const s = setup({ startMs: slot.start });
    const result = await watchCancellations(s.deps, { ...base, date: DATE });
    expect(result).toEqual({ booked: [], held: false });
    expect(s.office.reservationQueries).toEqual([]);
  });

  it('starts watching at the exact instant the window opens', async () => {
    const s = setup({ startMs: slot.opensAt });
    const result = await watchCancellations(s.deps, { ...base, date: DATE });
    expect(result).toEqual({ booked: [`${DATE} P1`], held: false });
    expect(s.clock.now()).toBe(slot.opensAt);
  });

  it('waits for a single-day window that is not open yet', async () => {
    const startMs = slot.opensAt - 100000;
    const s = setup({ startMs });
    const result = await watchCancellations(s.deps, { ...base, date: DATE, stopAt: startMs + 90000 });
    expect(result).toEqual({ booked: [], held: false });
    expect(s.clock.now()).toBe(startMs + 90000);
    expect(s.office.reservationQueries).toEqual([]);
    expect(s.office.reserveCalls.size).toBe(0);
  });

  it('ends a single-day watch when the day is already held', async () => {
    const s = setup({ startMs: slot.opensAt + 1000 });
    reserve(s, 1, 2, slot);
    const result = await watchCancellations(s.deps, { ...base, date: DATE });
    expect(result).toEqual({ booked: [], held: true });
    expect(s.logger.lines).toEqual([`Already holding parking P2 on ${DATE}`]);
    expect(s.office.reserveCalls.size).toBe(0);
  });

  it('counts a dry-run booking without reserving or notifying, and lists the free rooms', async () => {
    const s = setup({ startMs: slot.opensAt + 1000 });
    const result = await watchCancellations(s.deps, { ...base, date: DATE, dryRun: true });
    expect(result).toEqual({ booked: [`${DATE} P1`], held: false });
    expect(s.logger.lines[0]).toBe(`${DATE}: 2 free (P1, P2)`);
    expect(s.office.stored).toEqual([]);
    expect(s.notifier.sent).toEqual([]);
  });

  it('reports each day once in a multi-round dry run', async () => {
    const s = setup({ startMs: bothOpen });
    const result = await watchCancellations(s.deps, { ...base, date: null, dryRun: true, stopAt: bothOpen + 90000 });
    expect(result).toEqual({ booked: [`${DATE} P1`, `${OTHER_DATE} P1`], held: false });
    expect(s.office.reserveCalls.size).toBe(0);
  });

  it('abandons the round on a network error and keeps watching', async () => {
    const s = setup({ startMs: slot.opensAt + 1000 });
    s.office.failNextCalls(1, () => new NetworkError('reset'));
    const result = await watchCancellations(s.deps, { ...base, date: DATE });
    expect(result).toEqual({ booked: [`${DATE} P1`], held: false });
    expect(s.logger.lines).toContain('Network error; retrying next round: reset');
    expect(s.clock.now()).toBe(slot.opensAt + 1000 + 30000);
  });

  it.each([
    { name: 'explicit date', date: DATE, stopAt: null },
    { name: 'no date', date: null, stopAt: slot.opensAt + 40000 },
  ])('announces a booking confirmed one round late ($name)', async ({ date, stopAt }) => {
    const startMs = date === null ? bothOpen : slot.opensAt + 1000;
    const s = setup({ startMs, rooms: [room(1)] });
    s.office.failNextReserveWithNetworkError({ stored: true });
    // Let the day's pre-check through, then fail the verification that follows the reserve.
    s.office.failNextCalls(1, () => new NetworkError('reset'), 'reservations', 1);
    const result = await watchCancellations(s.deps, { ...base, date, stopAt: stopAt === null ? null : startMs + 40000 });
    expect([...result.booked].sort()).toEqual(date === null ? [`${DATE} P1`, `${OTHER_DATE} P1`] : [`${DATE} P1`]);
    if (date !== null) expect(s.clock.now()).toBe(startMs + 30000);
    expect(s.office.stored.filter((r) => r.start === slot.start)).toHaveLength(1);
    expect(s.notifier.sent.filter((n) => n.title === 'Parking space booked' && n.message.startsWith(`P1 on ${DATE}`))).toHaveLength(1);
  });

  it('announces a late-appearing booking after a network error that looked like a failure', async () => {
    const s = setup({
      rooms: [room(1)],
      startMs: slot.opensAt + 1000,
      onSleep: (n) => {
        if (n === 1) reserve(s, 1, 1, slot);
      },
    });
    s.office.failNextReserveWithNetworkError({ stored: false });
    const result = await watchCancellations(s.deps, { ...base, date: DATE });
    expect(result).toEqual({ booked: [`${DATE} P1`], held: false });
    expect(s.notifier.sent).toHaveLength(1);
  });

  it('does not announce a reservation made elsewhere after a plain failed round', async () => {
    const s = setup({
      rooms: [room(1)],
      startMs: bothOpen,
      onSleep: (n) => {
        if (n === 1) reserve(s, 1, 1, slot);
      },
    });
    s.office.takeRoom(1, slot);
    s.office.takeRoom(1, otherSlot);
    const result = await watchCancellations(s.deps, { ...base, date: null, stopAt: bothOpen + 60000 });
    expect(result).toEqual({ booked: [], held: false });
    expect(s.notifier.sent).toEqual([]);
  });

  it('announces a booking once when an unknown outcome is settled by a normal booking', async () => {
    const s = setup({ rooms: [room(1)], startMs: slot.opensAt + 1000 });
    s.office.takeRoom(1, bookingSlot('2026-11-30', config));
    s.office.failNextReserveWithNetworkError({ stored: false });
    // Pre-checks of both open days pass; the verification after the failed reserve does not.
    s.office.failNextCalls(1, () => new NetworkError('reset'), 'reservations', 2);
    const result = await watchCancellations(s.deps, { ...base, date: null, stopAt: slot.opensAt + 1000 + 120000 });
    expect(result.booked).toEqual([`${DATE} P1`]);
    expect(s.notifier.sent).toHaveLength(1);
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

  it('rethrows the session error even when the notification fails', async () => {
    const s = setup({
      startMs: slot.opensAt + 1000,
      notifier: {
        notify: async () => {
          throw new Error('no notification daemon');
        },
      },
    });
    s.office.failNextCalls(1, () => new SessionExpiredError('expired'));
    await expect(watchCancellations(s.deps, { ...base, date: DATE })).rejects.toBeInstanceOf(SessionExpiredError);
    expect(s.logger.lines.at(-1)).toBe('Could not send the "Session expired" notification: Error: no notification daemon');
  });

  it.each([
    ['an Error', () => new Error(`${'x'.repeat(120)}\nsecond line`), 'x'.repeat(100)],
    ['a short message', () => new TypeError('boom'), 'boom'],
    ['a thrown string', () => /** @type {any} */ ('plain\nrest'), 'plain'],
  ])('announces that the watch stopped on an unexpected error (%s) and rethrows it', async (_name, make, shown) => {
    const s = setup({ startMs: slot.opensAt + 1000 });
    s.office.failNextCalls(1, make);
    await expect(watchCancellations(s.deps, { ...base, date: DATE })).rejects.toBeDefined();
    expect(s.notifier.sent).toEqual([{ title: 'Watch stopped', message: shown }]);
  });

  it('rethrows the original error when the Watch stopped notification fails', async () => {
    const s = setup({
      startMs: slot.opensAt + 1000,
      notifier: { notify: async () => { throw new Error('no notification daemon'); } },
    });
    s.office.failNextCalls(1, () => new Error('boom'));
    await expect(watchCancellations(s.deps, { ...base, date: DATE })).rejects.toThrow('boom');
    expect(s.logger.lines.at(-1)).toBe('Could not send the "Watch stopped" notification: Error: no notification daemon');
  });
});
