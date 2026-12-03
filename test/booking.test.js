import { describe, expect, it } from 'vitest';
import { NetworkError } from '../src/application/errors.js';
import { bookDesk } from '../src/application/bookDesk.js';
import { attemptBooking, bookParking, existingParking, loadCandidates } from '../src/application/bookParking.js';
import { runScheduledBooking } from '../src/application/scheduledBooking.js';
import { bookingSlot, formatLocal } from '../src/domain/time.js';
import { makeConfig } from './support/config.js';
import { createFakeIoffice } from './support/fakeIoffice.js';
import { createFakeClock, createMemoryLogger, createRecordingNotifier } from './support/fakes.js';

const DATE = '2026-12-02';
const USER = 7;

const parkingRoom = (/** @type {number} */ id, /** @type {Partial<import('../src/domain/types.js').Room>} */ extra = {}) => ({
  id,
  name: `P${id}`,
  floorId: 42,
  typeId: 30,
  sizeLabel: 'Large',
  description: '',
  ...extra,
});

/**
 * @param {{
 *   rooms?: any[], config?: import('../src/domain/types.js').Config, startOffsetMs?: number,
 *   serverLeadMinutes?: number, serverOffsetMs?: number, shapes?: any[],
 * }} options
 */
function setup({ rooms = [parkingRoom(1), parkingRoom(2)], config = makeConfig(), startOffsetMs = 0, serverLeadMinutes, serverOffsetMs, shapes } = {}) {
  const slot = bookingSlot(DATE, config);
  const clock = createFakeClock(slot.opensAt + startOffsetMs);
  const office = createFakeIoffice({
    rooms,
    shapes,
    clock,
    leadMinutes: serverLeadMinutes ?? config.parking.leadMinutes,
    serverOffsetMs,
  });
  const notifier = createRecordingNotifier();
  const logger = createMemoryLogger();
  const deps = { gateway: office.gateway, clock, logger, notifier };
  return { slot, clock, office, notifier, logger, deps, config };
}

const input = (/** @type {ReturnType<typeof setup>} */ s, extra = {}) => ({
  config: s.config,
  userId: USER,
  date: DATE,
  dryRun: false,
  ...extra,
});

describe('bookParking', () => {
  it('books the first free candidate in preference order and notifies once', async () => {
    const s = setup({ rooms: [parkingRoom(1, { floorId: 41 }), parkingRoom(2, { floorId: 42 })] });
    const result = await bookParking(s.deps, input(s));
    expect(result).toEqual({ booked: true, already: false, room: 'P2' });
    expect(s.office.stored).toEqual([
      { id: 1, userId: USER, roomId: 2, centerId: 20, start: s.slot.start, end: s.slot.end, checkedIn: false },
    ]);
    expect(s.notifier.sent).toEqual([{ title: 'Parking space booked', message: 'P2 on 2026-12-02 08:45-16:00' }]);
  });

  it('books the next candidate when the first is taken between listing and booking', async () => {
    const s = setup();
    const preloaded = await loadCandidates(s.deps, { config: s.config, slot: s.slot });
    s.office.takeRoom(1, s.slot);
    const result = await bookParking(s.deps, input(s, { preloaded }));
    expect(result.room).toBe('P2');
    expect(s.office.stored.filter((r) => r.userId === USER).map((r) => r.roomId)).toEqual([2]);
    expect(s.office.reserveCalls.get(1)).toBe(1);
    expect(s.logger.lines).toContain('P1 refused: reservations.error.Room_Unavailable');
  });

  it('stores nothing and stays quiet on a dry run', async () => {
    const s = setup();
    const result = await bookParking(s.deps, input(s, { dryRun: true }));
    expect(result).toEqual({ booked: true, already: false, room: 'P1' });
    expect(s.office.stored).toEqual([]);
    expect(s.notifier.sent).toEqual([]);
  });

  it('does not book again when a parking reservation already covers the slot', async () => {
    const s = setup();
    await s.office.gateway.reserve({ userId: USER, roomId: 2, centerId: 20, slot: s.slot });
    const result = await bookParking(s.deps, input(s));
    expect(result).toEqual({ booked: true, already: true, room: 'P2' });
    expect(s.office.stored).toHaveLength(1);
    expect(s.notifier.sent).toEqual([]);
    expect(s.logger.lines).toContain('Already holding parking P2 on 2026-12-02');
  });

  it('stops after the grace period when the lead time is still closed', async () => {
    const s = setup({ startOffsetMs: 21000, serverLeadMinutes: 8639 });
    const result = await bookParking(s.deps, input(s));
    expect(result).toEqual({ booked: false, already: false });
    expect(s.office.stored).toEqual([]);
    expect(s.notifier.sent).toEqual([{ title: 'Parking booking failed', message: 'No parking space booked for 2026-12-02' }]);
  });

  it('retries every 250 ms while the lead time is closed within the grace period', async () => {
    const s = setup({ startOffsetMs: -1000 });
    const result = await bookParking(s.deps, input(s));
    expect(result.booked).toBe(true);
    expect(s.clock.now()).toBe(s.slot.opensAt);
    expect(s.office.reserveCalls.get(1)).toBe(5);
  });

  it('gives up retrying after the retry window', async () => {
    const config = makeConfig({ retryWindowSeconds: 2 });
    const s = setup({ config, startOffsetMs: -4000 });
    const result = await bookParking(s.deps, input(s));
    expect(result.booked).toBe(false);
    expect(s.clock.now()).toBe(s.slot.opensAt - 4000 + 2000);
    expect(s.office.reserveCalls.get(1)).toBe(8);
  });

  it('stops at once when the window is more than 5 s away, instead of polling', async () => {
    const s = setup({ startOffsetMs: -60000 });
    const result = await bookParking(s.deps, input(s));
    expect(result).toEqual({ booked: false, already: false });
    expect(s.office.reserveCalls.get(1)).toBe(1);
    expect(s.clock.now()).toBe(s.slot.opensAt - 60000);
    expect(s.logger.lines).toContain(`Booking window opens ${formatLocal(s.slot.opensAt, s.config.timeZone)}`);
    expect(s.notifier.sent.map((n) => n.title)).toEqual(['Parking booking failed']);
  });

  it.each([
    [-5000, true],
    [-5001, false],
  ])('keeps retrying exactly at the 5 s boundary (offset %i)', async (startOffsetMs, retries) => {
    const s = setup({ startOffsetMs });
    await bookParking(s.deps, input(s));
    expect((s.office.reserveCalls.get(1) ?? 0) > 1).toBe(retries);
  });

  it.each([
    { stored: true, expectedRoom: 'P1', calls: [1] },
    { stored: false, expectedRoom: 'P2', calls: [1, 2] },
  ])('recovers from a network error (stored: $stored)', async ({ stored, expectedRoom, calls }) => {
    const s = setup();
    s.office.failNextReserveWithNetworkError({ stored });
    const result = await bookParking(s.deps, input(s));
    expect(result).toEqual({ booked: true, already: false, room: expectedRoom });
    expect(s.office.stored).toHaveLength(1);
    expect([...s.office.reserveCalls.keys()]).toEqual(calls);
    expect(s.notifier.sent).toHaveLength(1);
  });

  it('backs off and ends at the deadline when every request fails with a network error', async () => {
    const config = makeConfig({ retryWindowSeconds: 5 });
    const s = setup({ config });
    const gateway = { ...s.office.gateway, reserve: async () => { throw new NetworkError('down'); } };
    const result = await bookParking({ ...s.deps, gateway }, input(s));
    expect(result).toEqual({ booked: false, already: false });
    expect(s.clock.now()).toBeGreaterThanOrEqual(s.slot.opensAt + 5000);
    expect(s.office.stored).toEqual([]);
    expect(s.notifier.sent.map((n) => n.title)).toEqual(['Parking booking failed']);
  });

  it('never books a second room while the outcome of a stored request is unknown', async () => {
    const s = setup();
    s.office.failNextReserveWithNetworkError({ stored: true });
    const flaky = s.office.gateway.reservations;
    let calls = 0;
    const gateway = {
      ...s.office.gateway,
      reservations: async (/** @type {number} */ u, /** @type {number} */ f, /** @type {number} */ t) => {
        // First call is the pre-check in bookParking, the second is the verification after the failed reserve.
        if (++calls === 2) throw new NetworkError('down');
        return flaky(u, f, t);
      },
    };
    const result = await bookParking({ ...s.deps, gateway }, input(s));
    expect(result).toEqual({ booked: true, already: false, room: 'P1' });
    expect(s.office.stored).toHaveLength(1);
    expect(s.office.reserveCalls.has(2)).toBe(false);
    expect(s.notifier.sent.map((n) => n.title)).toEqual(['Parking space booked']);
  });

  it('keeps verifying through repeated network errors before trying another room', async () => {
    const s = setup();
    s.office.failNextReserveWithNetworkError({ stored: false });
    const failing = s.office.gateway.reservations;
    let calls = 0;
    const gateway = {
      ...s.office.gateway,
      reservations: async (/** @type {number} */ u, /** @type {number} */ f, /** @type {number} */ t) => {
        if (++calls >= 2 && calls <= 4) throw new NetworkError('down');
        return failing(u, f, t);
      },
    };
    const before = s.clock.now();
    const result = await bookParking({ ...s.deps, gateway }, input(s));
    expect(result.room).toBe('P1');
    expect(s.office.stored).toHaveLength(1);
    expect(s.clock.now() - before).toBe(1500);
  });

  it('fails after the one-second refresh when nothing is free', async () => {
    const s = setup();
    s.office.takeRoom(1, s.slot);
    s.office.takeRoom(2, s.slot);
    const before = s.clock.now();
    const result = await bookParking(s.deps, input(s));
    expect(result.booked).toBe(false);
    expect(s.clock.now() - before).toBe(1000);
    expect(s.notifier.sent.map((n) => n.title)).toEqual(['Parking booking failed']);
  });

  it('stops when every free candidate is refused', async () => {
    const s = setup();
    const preloaded = await loadCandidates(s.deps, { config: s.config, slot: s.slot });
    s.office.takeRoom(1, s.slot);
    s.office.takeRoom(2, s.slot);
    const result = await bookParking(s.deps, input(s, { preloaded }));
    expect(result.booked).toBe(false);
    expect([...s.office.reserveCalls.entries()]).toEqual([[1, 1], [2, 1]]);
    expect(s.notifier.sent).toHaveLength(1);
  });

  it('refreshes stale candidates and keeps going when the refresh finds free ones', async () => {
    const s = setup();
    const result = await bookParking(s.deps, input(s, { preloaded: [] }));
    expect(result.room).toBe('P1');
    expect(s.logger.lines).toContain('No free parking space; refreshing in 1 s');
  });

  it('rethrows unexpected errors from the verification between passes', async () => {
    const s = setup();
    s.office.failNextReserveWithNetworkError({ stored: true });
    let calls = 0;
    const gateway = {
      ...s.office.gateway,
      reservations: async (/** @type {number} */ u, /** @type {number} */ f, /** @type {number} */ t) => {
        if (++calls === 2) throw new NetworkError('down');
        if (calls === 3) throw new Error('boom');
        return s.office.gateway.reservations(u, f, t);
      },
    };
    await expect(bookParking({ ...s.deps, gateway }, input(s))).rejects.toThrow('boom');
  });

  it('retries once more at exactly the end of the grace period', async () => {
    const s = setup({ startOffsetMs: 20000, serverLeadMinutes: 8639 });
    await bookParking(s.deps, input(s));
    expect(s.office.reserveCalls.get(1)).toBe(2);
  });

});

describe('loadCandidates', () => {
  it.each([
    { name: 'no minimum', parking: {}, calls: 0 },
    { name: 'minimum length', parking: { minLengthM: 1 }, calls: 1 },
    { name: 'minimum width', parking: { minWidthM: 1 }, calls: 1 },
  ])('reads shapes only when a minimum size is configured ($name)', async ({ parking, calls }) => {
    const shapes = [{ roomId: 1, area: 15, points: [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 3 }, { x: 0, y: 3 }] }];
    const s = setup({ shapes, config: makeConfig({ parking: { ...makeConfig().parking, ...parking } }) });
    const candidates = await loadCandidates(s.deps, { config: s.config, slot: s.slot });
    expect(s.office.shapesCalls()).toBe(calls);
    expect(candidates[0]?.footprint === null).toBe(calls === 0);
  });
});

describe('existingParking and attemptBooking', () => {
  it('ignores reservations of other room types and other days', async () => {
    const s = setup({ rooms: [parkingRoom(1), { ...parkingRoom(5), typeId: 31 }] });
    await s.office.gateway.reserve({ userId: USER, roomId: 5, centerId: 20, slot: s.slot });
    expect(await existingParking(s.deps, { config: s.config, userId: USER, slot: s.slot })).toBeNull();
    const nextDay = { start: s.slot.start + 86400000, end: s.slot.end + 86400000 };
    await s.office.gateway.reserve({ userId: USER, roomId: 1, centerId: 20, slot: nextDay });
    expect(await existingParking(s.deps, { config: s.config, userId: USER, slot: s.slot })).toBeNull();
  });

  it('reports a dry run and a recovered network error without lead-time closure', async () => {
    const s = setup();
    const candidates = await loadCandidates(s.deps, { config: s.config, slot: s.slot });
    const base = { config: s.config, userId: USER, slot: s.slot, candidates };
    expect(await attemptBooking(s.deps, { ...base, dryRun: true })).toEqual({ booked: true, room: 'P1', leadTimeClosed: false, refusedIds: [], networkError: false, unknownOutcome: false });
    expect(s.logger.lines).toContain('Dry run: would book P1');
    s.office.failNextReserveWithNetworkError({ stored: true });
    expect(await attemptBooking(s.deps, { ...base, dryRun: false })).toEqual({ booked: true, room: 'P1', leadTimeClosed: false, refusedIds: [], networkError: true, unknownOutcome: false });
    expect(s.logger.lines).toContain('Network error booking P1; checking whether it went through');
  });

  it('stops the pass when it cannot verify a failed request', async () => {
    const s = setup();
    const candidates = await loadCandidates(s.deps, { config: s.config, slot: s.slot });
    s.office.failNextReserveWithNetworkError({ stored: true });
    s.office.failNextCalls(1, () => new NetworkError('connection reset'), 'reservations');
    const outcome = await attemptBooking(s.deps, { config: s.config, userId: USER, slot: s.slot, candidates, dryRun: false });
    expect(outcome).toEqual({ booked: false, leadTimeClosed: false, refusedIds: [], networkError: true, unknownOutcome: true });
    expect(s.office.reserveCalls.has(2)).toBe(false);
    expect(s.logger.lines).toContain('Could not verify the reservation; outcome unknown');
  });

  it('does not mutate or reserve occupied candidates', async () => {
    const s = setup();
    s.office.takeRoom(1, s.slot);
    const candidates = await loadCandidates(s.deps, { config: s.config, slot: s.slot });
    const snapshot = structuredClone(candidates);
    const outcome = await attemptBooking(s.deps, { config: s.config, userId: USER, slot: s.slot, candidates, dryRun: false });
    expect(outcome).toEqual({ booked: true, room: 'P2', leadTimeClosed: false, refusedIds: [], networkError: false, unknownOutcome: false });
    expect(candidates).toEqual(snapshot);
    expect(s.office.reserveCalls.has(1)).toBe(false);
  });

  it('only matches reservations that overlap the slot', async () => {
    const s = setup();
    const hour = 3600000;
    s.clock.advance(8 * hour);
    s.office.takeRoom(1, s.slot);
    await s.office.gateway.reserve({ userId: USER, roomId: 1, centerId: 20, slot: { start: s.slot.end, end: s.slot.end + hour } });
    await s.office.gateway.reserve({ userId: USER, roomId: 2, centerId: 20, slot: { start: s.slot.start - hour, end: s.slot.start } });
    expect(await existingParking(s.deps, { config: s.config, userId: USER, slot: s.slot })).toBeNull();
  });

  it('rethrows errors that are not network errors', async () => {
    const s = setup();
    const candidates = await loadCandidates(s.deps, { config: s.config, slot: s.slot });
    const boom = async () => { throw new Error('boom'); };
    const request = { config: s.config, userId: USER, slot: s.slot, candidates, dryRun: false };
    await expect(attemptBooking({ gateway: { ...s.office.gateway, reserve: boom }, logger: s.logger }, request)).rejects.toThrow('boom');
    const unverifiable = {
      ...s.office.gateway,
      reserve: async () => { throw new NetworkError('down'); },
      reservations: boom,
    };
    await expect(attemptBooking({ gateway: unverifiable, logger: s.logger }, request)).rejects.toThrow('boom');
  });
});

describe('bookDesk', () => {
  const deskRooms = [parkingRoom(1), { ...parkingRoom(9), name: 'D9', typeId: 31, floorId: 50 }];
  const deskConfig = () => makeConfig({ desk: { roomId: 9, name: 'D9' } });

  it('skips when no desk is configured', async () => {
    const s = setup();
    expect(await bookDesk(s.deps, input(s))).toEqual({ booked: true, already: false, skipped: true });
    expect(s.office.stored).toEqual([]);
  });

  it('does not book a desk that is already reserved', async () => {
    const s = setup({ rooms: deskRooms, config: deskConfig() });
    await s.office.gateway.reserve({ userId: USER, roomId: 9, centerId: 20, slot: s.slot });
    expect(await bookDesk(s.deps, input(s))).toEqual({ booked: true, already: true, skipped: false });
    expect(s.office.stored).toHaveLength(1);
    expect(s.notifier.sent).toEqual([]);
    expect(s.logger.lines).toContain('Already holding desk D9 on 2026-12-02');
  });

  it('books and notifies when free, but only logs on a dry run', async () => {
    const s = setup({ rooms: deskRooms, config: deskConfig() });
    expect(await bookDesk(s.deps, input(s, { dryRun: true }))).toEqual({ booked: true, already: false, skipped: false });
    expect(s.office.stored).toEqual([]);
    expect(s.logger.lines).toContain('Dry run: would book desk D9 on 2026-12-02');
    expect(await bookDesk(s.deps, input(s))).toEqual({ booked: true, already: false, skipped: false });
    expect(s.office.stored).toEqual([
      { id: 1, userId: USER, roomId: 9, centerId: 20, start: s.slot.start, end: s.slot.end, checkedIn: false },
    ]);
    expect(s.notifier.sent).toEqual([{ title: 'Desk booked', message: 'D9 on 2026-12-02' }]);
  });

  it('retries on lead time, up to 20 attempts', async () => {
    const s = setup({ rooms: deskRooms, config: deskConfig(), startOffsetMs: -1000 });
    expect((await bookDesk(s.deps, input(s))).booked).toBe(true);
    expect(s.office.reserveCalls.get(9)).toBe(3);

    const closed = setup({ rooms: deskRooms, config: deskConfig(), startOffsetMs: -600000 });
    expect(await bookDesk(closed.deps, input(closed))).toEqual({ booked: false, already: false, skipped: false });
    expect(closed.office.reserveCalls.get(9)).toBe(20);
    expect(closed.notifier.sent).toEqual([{ title: 'Desk booking failed', message: 'Could not book D9 on 2026-12-02' }]);
  });

  it('does not retry other refusals nor late lead-time refusals', async () => {
    const taken = setup({ rooms: deskRooms, config: deskConfig() });
    taken.office.takeRoom(9, taken.slot);
    expect(await bookDesk(taken.deps, input(taken))).toEqual({ booked: false, already: false, skipped: false });
    expect(taken.office.reserveCalls.get(9)).toBe(1);

    const late = setup({ rooms: deskRooms, config: deskConfig(), startOffsetMs: 21000, serverLeadMinutes: 8639 });
    expect((await bookDesk(late.deps, input(late))).booked).toBe(false);
    expect(late.office.reserveCalls.get(9)).toBe(1);
  });

  it.each([
    { stored: true, calls: 1 },
    { stored: false, calls: 2 },
  ])('recovers from a network error (stored: $stored)', async ({ stored, calls }) => {
    const s = setup({ rooms: deskRooms, config: deskConfig() });
    s.office.failNextReserveWithNetworkError({ stored });
    expect(await bookDesk(s.deps, input(s))).toEqual({ booked: true, already: false, skipped: false });
    expect(s.office.stored).toHaveLength(1);
    expect(s.office.reserveCalls.get(9)).toBe(calls);
    expect(s.notifier.sent).toHaveLength(1);
  });

  it('recognises the desk by its id, not by its name', async () => {
    const renamed = setup({ rooms: [parkingRoom(1), { ...deskRooms[1], name: 'Renamed desk' }], config: deskConfig() });
    await renamed.office.gateway.reserve({ userId: USER, roomId: 9, centerId: 20, slot: renamed.slot });
    expect((await bookDesk(renamed.deps, input(renamed))).already).toBe(true);

    const lookalike = setup({ rooms: [...deskRooms, { ...parkingRoom(10), name: 'D9', typeId: 31, floorId: 50 }], config: deskConfig() });
    await lookalike.office.gateway.reserve({ userId: USER, roomId: 10, centerId: 20, slot: lookalike.slot });
    expect((await bookDesk(lookalike.deps, input(lookalike))).already).toBe(false);
  });

  it('only counts overlapping reservations of the configured desk', async () => {
    const s = setup({ rooms: deskRooms, config: deskConfig() });
    const hour = 3600000;
    s.clock.advance(8 * hour);
    await s.office.gateway.reserve({ userId: USER, roomId: 1, centerId: 20, slot: s.slot });
    await s.office.gateway.reserve({ userId: USER, roomId: 9, centerId: 20, slot: { start: s.slot.end, end: s.slot.end + hour } });
    await s.office.gateway.reserve({ userId: USER, roomId: 9, centerId: 20, slot: { start: s.slot.start - hour, end: s.slot.start } });
    expect((await bookDesk(s.deps, input(s))).already).toBe(false);
  });

  it('retries once more at exactly the end of the grace period and logs refusals', async () => {
    const s = setup({ rooms: deskRooms, config: deskConfig(), startOffsetMs: 20000, serverLeadMinutes: 8639 });
    await bookDesk(s.deps, input(s));
    expect(s.office.reserveCalls.get(9)).toBe(2);
    expect(s.logger.lines).toContain('D9 refused: reservations.error.Max_Lead_Time');
  });

  it('rethrows unexpected errors', async () => {
    const s = setup({ rooms: deskRooms, config: deskConfig() });
    const gateway = { ...s.office.gateway, reserve: async () => { throw new Error('boom'); } };
    await expect(bookDesk({ ...s.deps, gateway }, input(s))).rejects.toThrow('boom');
  });
});

describe('runScheduledBooking', () => {
  const run = (/** @type {ReturnType<typeof setup>} */ s, extra = {}) =>
    runScheduledBooking(s.deps, { config: s.config, date: DATE, now: false, dryRun: false, ...extra });

  it('logs the target, the user and the wait', async () => {
    const s = setup({ startOffsetMs: -2000, serverOffsetMs: 100 });
    await run(s);
    expect(s.logger.lines.some((l) => l.startsWith('Target 2026-12-02, booking opens '))).toBe(true);
    expect(s.logger.lines).toContain('User Sam Doe (7), server offset 100 ms');
    expect(s.logger.lines).toContain('Waiting 2050 ms until opening');
  });

  it.each([
    { startOffsetMs: -600000, waits: false },
    { startOffsetMs: -600001, waits: true },
  ])('waits for the early preparation only before ten minutes ($startOffsetMs)', async ({ startOffsetMs, waits }) => {
    const s = setup({ startOffsetMs });
    const seen = /** @type {number[]} */ ([]);
    const gateway = { ...s.office.gateway, currentUser: async () => { seen.push(s.clock.now()); return s.office.gateway.currentUser(); } };
    await runScheduledBooking({ ...s.deps, gateway }, { config: s.config, date: DATE, now: false, dryRun: false });
    expect(seen).toEqual([s.slot.opensAt - 600000]);
    expect(s.logger.lines.includes('Waiting until 10 minutes before opening')).toBe(waits);
  });

  it.each([
    { startOffsetMs: 150, waits: false },
    { startOffsetMs: 149, waits: true },
    { startOffsetMs: 1000, waits: false },
  ])('does not wait when the firing time has passed ($startOffsetMs)', async ({ startOffsetMs, waits }) => {
    const s = setup({ startOffsetMs });
    await run(s);
    expect(s.clock.now()).toBe(s.slot.opensAt + Math.max(startOffsetMs, 150));
    expect(s.logger.lines.some((l) => l.startsWith('Waiting ') && l.endsWith(' until opening'))).toBe(waits);
  });

  it('logs which candidates are free', async () => {
    const s = setup();
    await run(s);
    expect(s.logger.lines).toContain('2 candidates, free: P1, P2');
    const none = setup();
    none.office.takeRoom(1, none.slot);
    none.office.takeRoom(2, none.slot);
    await run(none);
    expect(none.logger.lines).toContain('2 candidates, free: none');
  });

  it('waits for opening and books exactly then', async () => {
    const s = setup({ startOffsetMs: -2000 });
    expect(await run(s)).toBe(0);
    expect(s.office.stored.map((r) => r.roomId)).toEqual([1]);
    expect(s.clock.now()).toBe(s.slot.opensAt + 150);
  });

  it('fires earlier by the positive server offset only', async () => {
    const ahead = setup({ startOffsetMs: -2000, serverOffsetMs: 100 });
    await run(ahead);
    expect(ahead.clock.now()).toBe(ahead.slot.opensAt + 50);
    const behind = setup({ startOffsetMs: -2000, serverOffsetMs: -100 });
    await run(behind);
    expect(behind.clock.now()).toBe(behind.slot.opensAt + 150);
  });

  it('preloads before the final wait and fires the booking request first', async () => {
    const s = setup({ startOffsetMs: -3600000 });
    /** @type {{name:string, at:number}[]} */
    const calls = [];
    const record = (/** @type {string} */ name) => calls.push({ name, at: s.clock.now() });
    const g = s.office.gateway;
    const gateway = {
      ...g,
      currentUser: () => (record('currentUser'), g.currentUser()),
      serverOffsetMs: () => (record('serverOffsetMs'), g.serverOffsetMs()),
      rooms: (/** @type {number[]} */ f) => (record('rooms'), g.rooms(f)),
      shapes: (/** @type {number[]} */ f) => (record('shapes'), g.shapes(f)),
      reservations: (/** @type {number} */ u, /** @type {number} */ a, /** @type {number} */ b) => (record('reservations'), g.reservations(u, a, b)),
      reserve: (/** @type {Parameters<typeof g.reserve>[0]} */ r) => (record('reserve'), g.reserve(r)),
    };
    await runScheduledBooking({ ...s.deps, gateway }, { config: s.config, date: DATE, now: false, dryRun: false });
    const fireAt = s.slot.opensAt + 150;
    const before = calls.filter((c) => c.at < fireAt).map((c) => c.name);
    expect(before).toContain('rooms');
    expect(before).toContain('reservations');
    expect(before).not.toContain('reserve');
    const after = calls.filter((c) => c.at >= fireAt).map((c) => c.name);
    expect(after).toEqual(['reserve']);
  });

  it('books immediately with now', async () => {
    const s = setup({ startOffsetMs: -3600000, serverLeadMinutes: 8640 + 60 });
    expect(await run(s, { now: true })).toBe(0);
    expect(s.clock.now()).toBe(s.slot.opensAt - 3600000);
  });

  it('picks the next target date when none is given', async () => {
    const s = setup({ startOffsetMs: -2000 });
    expect(await run(s, { date: null })).toBe(0);
    expect(s.office.stored[0].start).toBe(s.slot.start);
  });

  it('does not load candidates when parking is already held', async () => {
    const s = setup();
    await s.office.gateway.reserve({ userId: USER, roomId: 1, centerId: 20, slot: s.slot });
    expect(await run(s)).toBe(0);
    expect(s.logger.lines.some((l) => /candidates/.test(l))).toBe(false);
    expect(s.office.stored).toHaveLength(1);
  });

  it('returns 1 when parking fails, and 1 when only the desk fails', async () => {
    const full = setup();
    full.office.takeRoom(1, full.slot);
    full.office.takeRoom(2, full.slot);
    expect(await run(full)).toBe(1);

    const rooms = [parkingRoom(1), { ...parkingRoom(9), name: 'D9', typeId: 31 }];
    const noDesk = setup({ rooms, config: makeConfig({ desk: { roomId: 9, name: 'D9' } }) });
    noDesk.office.takeRoom(9, noDesk.slot);
    expect(await run(noDesk)).toBe(1);
    expect(noDesk.office.stored.some((r) => r.userId === USER && r.roomId === 1)).toBe(true);
  });
});
