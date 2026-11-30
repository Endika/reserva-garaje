export function createFakeClock(/** @type {number} */ startMs) {
  let current = startMs;
  return {
    now: () => current,
    sleep: async (/** @type {number} */ ms) => {
      current += ms;
    },
    advance: (/** @type {number} */ ms) => {
      current += ms;
    },
  };
}

export function createRecordingNotifier() {
  /** @type {{title:string,message:string}[]} */
  const sent = [];
  return {
    sent,
    notify: async (/** @type {string} */ title, /** @type {string} */ message) => {
      sent.push({ title, message });
    },
  };
}

export function createMemoryLogger() {
  /** @type {string[]} */
  const lines = [];
  return { lines, info: (/** @type {string} */ message) => void lines.push(message) };
}
