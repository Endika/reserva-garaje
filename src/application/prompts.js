/** @param {string} token @param {number} length @returns {number|undefined} zero-based index */
const optionIndex = (token, length) => {
  const n = Number(token);
  return Number.isInteger(n) && n >= 1 && n <= length ? n - 1 : undefined;
};

/**
 * @template T
 * @param {{prompter: import('./ports.js').Prompter}} deps
 * @param {string} question
 * @param {{fallback?: string, parse?: (raw: string) => T|undefined}} [options]  `parse` returns undefined for an invalid answer
 * @returns {Promise<T|string>}
 */
export async function askText({ prompter }, question, { fallback, parse = (raw) => /** @type {any} */ (raw) } = {}) {
  for (;;) {
    const raw = (await prompter.ask(question)).trim();
    if (raw === '' && fallback !== undefined) return fallback;
    const value = parse(raw);
    if (value !== undefined) return value;
  }
}

/**
 * @template T
 * @param {{prompter: import('./ports.js').Prompter, logger: import('./ports.js').Logger}} deps
 * @param {string} question
 * @param {{label:string, value:T}[]} options
 * @returns {Promise<T>}
 */
export async function askChoice({ prompter, logger }, question, options) {
  options.forEach((option, index) => logger.info(`  ${index + 1}) ${option.label}`));
  const index = await askText({ prompter }, question, {
    parse: (raw) => optionIndex(raw, options.length),
  });
  return /** @type {{label:string, value:T}} */ (options[/** @type {number} */ (index)]).value;
}

/**
 * @template T
 * @param {{prompter: import('./ports.js').Prompter, logger: import('./ports.js').Logger}} deps
 * @param {string} question
 * @param {{label:string, value:T}[]} options
 * @param {{allowEmpty: boolean}} flags
 * @returns {Promise<T[]>}
 */
export async function askMany({ prompter, logger }, question, options, { allowEmpty }) {
  options.forEach((option, index) => logger.info(`  ${index + 1}) ${option.label}`));
  const indexes = /** @type {number[]} */ (await askText({ prompter }, question, {
    parse: (raw) => {
      if (raw === '') return allowEmpty ? [] : undefined;
      const picked = raw.split(/[,\s]+/).map((token) => optionIndex(token, options.length));
      return picked.every((i) => i !== undefined) ? [...new Set(picked)] : undefined;
    },
  }));
  return indexes.map((i) => /** @type {{label:string, value:T}} */ (options[i]).value);
}
