import { describe, expect, it } from 'vitest';
import { parseArgs } from '../../src/cli/args.js';
import { runCommand } from '../../src/cli/run.js';
import { bookingSlot, zonedMs } from '../../src/domain/time.js';
import { makeConfig } from '../support/config.js';
import { createFakeIoffice } from '../support/fakeIoffice.js';
import { createFakeClock, createMemoryLogger, createRecordingNotifier } from '../support/fakes.js';

const DATE = '2026-12-02';
const OTHER_DATE = '2026-12-07';
const USER = 7;
const config = makeConfig();
const slot = bookingSlot(DATE, config);

const room = (/** @type {number} */ id) => ({ id, name: `P${id}`, floorId: 42, typeId: 30, sizeLabel: 'Large', description: '' });

/** @param {{startMs:number, rooms?:any[], onSleep?:(n:number)=>void}} options */
function setup({ startMs, rooms = [room(1), room(2)], onSleep = () => {} }) {
  const clock = createFakeClock(startMs, onSleep);
  const office = createFakeIoffice({ rooms, clock, leadMinutes: config.parking.leadMinutes });
  const notifier = createRecordingNotifier();
  const logger = createMemoryLogger();
  /** @type {{allowLogin:boolean}[]} */
  const tokenRequests = [];
  const session = {
    token: async (/** @type {{allowLogin:boolean}} */ options) => {
      tokenRequests.push(options);
      return 'tok';
    },
  };
  const ports = { gateway: office.gateway, session, clock, logger, notifier };
  return { clock, office, notifier, logger, tokenRequests, run: (/** @type {string[]} */ argv) => runCommand(ports, config, parseArgs(argv)) };
}

const hold = (/** @type {ReturnType<typeof setup>} */ s, /** @type {number} */ id, /** @type {number} */ roomId, checkedIn = false) =>
  s.office.stored.push({ id, userId: USER, roomId, centerId: 20, start: slot.start, end: slot.end, checkedIn });

describe('runCommand', () => {
  it('login asks the session for a token with login allowed', async () => {
    const s = setup({ startMs: slot.opensAt });
    expect(await s.run(['--login'])).toBe(0);
    expect(s.tokenRequests).toEqual([{ allowLogin: true }]);
    expect(s.logger.lines).toEqual(['Session OK']);
  });

  it('status shows the requested date', async () => {
    const s = setup({ startMs: slot.opensAt });
    expect(await s.run(['--status', '--date', OTHER_DATE])).toBe(0);
    expect(s.logger.lines).toEqual([`${OTHER_DATE}: 2 candidates, free: P1, P2`]);
  });

  it('status looks for the reservation of the signed-in user', async () => {
    const s = setup({ startMs: slot.opensAt });
    hold(s, 1, 1);
    expect(await s.run(['--status'])).toBe(0);
    expect(s.logger.lines).toEqual([`Already holding parking P1 on ${DATE}`]);
  });

  it('status without --date uses the next target date', async () => {
    const s = setup({ startMs: slot.opensAt });
    expect(await s.run(['--status'])).toBe(0);
    expect(s.logger.lines).toEqual([`${DATE}: 2 candidates, free: P1, P2`]);
  });

  it('book books the requested date, not the default target date, and exits 0', async () => {
    const bothOpen = zonedMs('2026-12-01', '09:00', config.timeZone);
    const s = setup({ startMs: bothOpen });
    expect(await s.run(['--now', '--date', DATE])).toBe(0);
    expect(s.office.stored.map((r) => [r.roomId, r.start, r.end])).toEqual([[1, slot.start, slot.end]]);
    expect(s.logger.lines[0]).toMatch(`Target ${DATE}, booking opens`);
    expect(s.clock.now()).toBe(bothOpen);
  });

  it('book without --now waits for the booking window before reserving', async () => {
    const s = setup({ startMs: slot.opensAt - 3600000 });
    expect(await s.run(['--date', DATE])).toBe(0);
    expect(s.office.stored).toHaveLength(1);
    expect(s.clock.now()).toBeGreaterThanOrEqual(slot.opensAt);
  });

  it('book uses the next target date when none is given', async () => {
    const s = setup({ startMs: slot.opensAt });
    expect(await s.run(['--now'])).toBe(0);
    expect(s.office.stored.map((r) => r.start)).toEqual([slot.start]);
  });

  it('book exits 1 when no space can be booked', async () => {
    const s = setup({ startMs: slot.opensAt, rooms: [room(1)] });
    s.office.takeRoom(1, slot);
    expect(await s.run(['--now', '--date', DATE])).toBe(1);
    expect(s.office.stored.map((r) => r.userId)).not.toContain(USER);
  });

  it('book with --dry-run sends no booking request', async () => {
    const s = setup({ startMs: slot.opensAt });
    await s.run(['--now', '--date', DATE, '--dry-run']);
    expect(s.office.stored).toEqual([]);
    expect([...s.office.reserveCalls.values()]).toEqual([]);
  });

  it('watch exits 0 once a space is booked', async () => {
    const s = setup({ startMs: slot.opensAt + 3600000 });
    expect(await s.run(['--watch', '--date', DATE])).toBe(0);
    expect(s.office.stored).toHaveLength(1);
  });

  it('watch --date exits 0 when a space is already held', async () => {
    const s = setup({ startMs: slot.opensAt + 3600000 });
    hold(s, 1, 1);
    expect(await s.run(['--watch', '--date', DATE])).toBe(0);
    expect(s.office.reserveCalls.size).toBe(0);
  });

  it('watch --date exits 1 when the slot has started and nothing is booked', async () => {
    const s = setup({ startMs: slot.start + 3600000 });
    expect(await s.run(['--watch', '--date', DATE])).toBe(1);
    expect(s.office.stored).toEqual([]);
  });

  it('watch passes --every as the interval between rounds', async () => {
    /** @type {ReturnType<typeof setup>} */
    let s;
    s = setup({
      startMs: slot.opensAt + 3600000,
      rooms: [room(1)],
      onSleep: (n) => {
        if (n === 2) s.office.freeRoom(1, slot);
      },
    });
    s.office.takeRoom(1, slot);
    const startMs = s.clock.now();
    expect(await s.run(['--watch', '--date', DATE, '--every', '45'])).toBe(0);
    expect(s.clock.now() - startMs).toBe(90000);
  });

  it('watch with --dry-run books nothing', async () => {
    const s = setup({ startMs: slot.opensAt + 3600000 });
    await s.run(['--watch', '--date', DATE, '--dry-run']);
    expect(s.office.stored).toEqual([]);
  });

  it('checkin checks in the reservation and exits 0', async () => {
    const s = setup({ startMs: slot.start + 5 * 60000 });
    hold(s, 1, 1);
    expect(await s.run(['--checkin'])).toBe(0);
    expect(s.office.stored.map((r) => r.checkedIn)).toEqual([true]);
  });

  it('checkin exits 1 when a reservation stays pending', async () => {
    const s = setup({ startMs: slot.start + 5 * 60000 });
    hold(s, 1, 1);
    s.office.refuseCheckInUntil(Number.MAX_SAFE_INTEGER);
    const startMs = s.clock.now();
    expect(await s.run(['--checkin', '--max-min', '2'])).toBe(1);
    expect(s.office.stored.map((r) => r.checkedIn)).toEqual([false]);
    expect(s.clock.now() - startMs).toBe(60000);
  });

  it.each([['--init'], ['--help']])('%s never reaches the dispatcher', async (flag) => {
    const s = setup({ startMs: slot.opensAt });
    await expect(s.run([flag])).rejects.toThrow('handled before dispatch');
  });
});
