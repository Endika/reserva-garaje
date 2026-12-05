import { describe, expect, it } from 'vitest';
import { createClock, systemClock } from '../../src/infrastructure/systemClock.js';

function setup() {
  let current = 1_000_000;
  /** @type {{callback: () => void, ms: number}[]} */
  const scheduled = [];
  /** @type {number[]} */
  const delays = [];
  const clock = createClock({
    now: () => current,
    setTimer: (callback, ms) => {
      delays.push(ms);
      scheduled.push({ callback, ms });
    },
  });
  /** Fires the pending timer after letting `elapsed` ms of wall-clock time pass. */
  const fire = (/** @type {number} */ elapsed) => {
    current += elapsed;
    /** @type {{callback: () => void}} */ (scheduled.shift()).callback();
  };
  return { clock, delays, fire, pending: () => scheduled.length, advance: (/** @type {number} */ ms) => void (current += ms), now: () => current };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('createClock', () => {
  it('reports the injected time', () => {
    const s = setup();
    expect(s.clock.now()).toBe(1_000_000);
  });

  it('splits a 30-day sleep into chunks of at most a minute and ends on the deadline', async () => {
    const s = setup();
    const start = s.now();
    const day30 = 30 * 86400000;
    let done = false;
    void s.clock.sleep(day30).then(() => void (done = true));
    while (s.pending() > 0) s.fire(s.delays.at(-1) ?? 0);
    await flush();
    expect(done).toBe(true);
    expect(Math.max(...s.delays)).toBe(60000);
    expect(s.delays).toHaveLength(day30 / 60000);
    expect(s.now() - start).toBe(day30);
  });

  it('uses a shorter last chunk for the remainder', async () => {
    const s = setup();
    let done = false;
    void s.clock.sleep(90000).then(() => void (done = true));
    s.fire(60000);
    expect(done).toBe(false);
    s.fire(30000);
    await flush();
    expect(s.delays).toEqual([60000, 30000]);
    expect(done).toBe(true);
  });

  it('ends the sleep when the clock jumps past the deadline', async () => {
    const s = setup();
    let done = false;
    void s.clock.sleep(86400000).then(() => void (done = true));
    s.fire(3 * 86400000);
    await flush();
    expect(done).toBe(true);
    expect(s.delays).toEqual([60000]);
    expect(s.pending()).toBe(0);
  });

  it.each([[0], [-5]])('does not wait for %i ms', async (ms) => {
    const s = setup();
    await s.clock.sleep(ms);
    expect(s.delays).toEqual([]);
  });
});

describe('systemClock', () => {
  it('reads the real time and really sleeps', async () => {
    const before = Date.now();
    expect(systemClock.now()).toBeGreaterThanOrEqual(before);
    await systemClock.sleep(20);
    expect(Date.now() - before).toBeGreaterThanOrEqual(19);
  });
});
