/** @typedef {{prompter: import('./ports.js').Prompter, say: (text:string) => void}} Talk */

/** Server-supplied text must not carry terminal control sequences. @param {string} value */
// eslint-disable-next-line no-control-regex -- stripping control characters is the point
export const printable = (value) => value.replace(/[\u0000-\u001f\u007f-\u009f]/g, '');

/** @param {string} token @param {number} length @returns {number|undefined} zero-based index */
const optionIndex = (token, length) => {
  const n = /^\d+$/.test(token) ? Number(token) : 0;
  return n >= 1 && n <= length ? n - 1 : undefined;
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
 * @param {Talk} deps
 * @param {{label:string}[]} options
 */
function listOptions({ say }, options) {
  options.forEach((option, index) => say(`  ${index + 1}) ${printable(option.label)}`));
}

/**
 * @template T
 * @param {Talk} deps
 * @param {string} question
 * @param {{label:string, value:T}[]} options
 * @returns {Promise<T>}
 */
export async function askChoice(deps, question, options) {
  listOptions(deps, options);
  const index = await askText(deps, question, { parse: (raw) => optionIndex(raw, options.length) });
  return /** @type {{label:string, value:T}} */ (options[/** @type {number} */ (index)]).value;
}

/**
 * @template T
 * @param {Talk} deps
 * @param {string} question
 * @param {{label:string, value:T}[]} options
 * @param {{allowEmpty?: boolean}} [flags]
 * @returns {Promise<T[]>}
 */
export async function askMany(deps, question, options, { allowEmpty = false } = {}) {
  listOptions(deps, options);
  const indexes = /** @type {number[]} */ (await askText(deps, question, {
    parse: (raw) => {
      if (raw === '') return allowEmpty ? [] : undefined;
      const picked = raw.split(/[,\s]+/).map((token) => optionIndex(token, options.length));
      return picked.every((i) => i !== undefined) ? [...new Set(picked)] : undefined;
    },
  }));
  return indexes.map((i) => /** @type {{label:string, value:T}} */ (options[i]).value);
}
