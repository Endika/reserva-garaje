const CHUNK_MS = 60000;

/**
 * Sleeps toward a wall-clock deadline in short chunks: one long timer would fire early beyond 2^31 ms
 * and would oversleep when the machine is suspended.
 * @param {{now: () => number, setTimer: (callback: () => void, ms: number) => unknown}} timing
 * @returns {import('../application/ports.js').Clock}
 */
export function createClock({ now, setTimer }) {
  return {
    now,
    sleep: (ms) =>
      new Promise((resolve) => {
        const deadline = now() + ms;
        const step = () => {
          const left = deadline - now();
          if (left <= 0) resolve();
          else setTimer(step, Math.min(left, CHUNK_MS));
        };
        step();
      }),
  };
}

export const systemClock = createClock({ now: () => Date.now(), setTimer: (callback, ms) => setTimeout(callback, ms) });
