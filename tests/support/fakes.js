export function createFakeClock(
  /** @type {number} */ startMs,
  /** @type {(sleeps:number)=>void} */ onSleep = () => {},
) {
  let current = startMs
  let sleeps = 0
  return {
    now: () => current,
    sleep: async (/** @type {number} */ ms) => {
      if (sleeps >= 10000) throw new Error('fake clock: too many sleeps')
      current += ms
      onSleep(++sleeps)
    },
    advance: (/** @type {number} */ ms) => {
      current += ms
    },
  }
}

export function createRecordingNotifier() {
  /** @type {{title:string,message:string}[]} */
  const sent = []
  return {
    sent,
    notify: async (/** @type {string} */ title, /** @type {string} */ message) => {
      sent.push({ title, message })
    },
  }
}

export function createMemoryLogger() {
  /** @type {string[]} */
  const lines = []
  return { lines, info: (/** @type {string} */ message) => void lines.push(message) }
}

/** @param {string[]} answers */
export function createScriptedPrompter(answers) {
  const queue = [...answers]
  /** @type {string[]} */
  const asked = []
  return {
    asked,
    ask: async (/** @type {string} */ question) => {
      asked.push(question)
      const answer = queue.shift()
      if (answer === undefined)
        throw new Error(`scripted prompter: no answer left for "${question}"`)
      return answer
    },
  }
}

export function createMemoryConfigStore(/** @type {{exists?: boolean}} */ { exists = false } = {}) {
  /** @type {import('../../src/domain/types.js').Config[]} */
  const saved = []
  return {
    path: '/home/sam/garaje/config.json',
    saved,
    exists: () => exists,
    save: (/** @type {import('../../src/domain/types.js').Config} */ config) =>
      void saved.push(config),
  }
}
