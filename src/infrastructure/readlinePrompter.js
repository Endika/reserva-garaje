import { createInterface } from 'node:readline';
import { InputEndedError } from '../application/errors.js';

/**
 * @param {{input?: NodeJS.ReadableStream, output?: NodeJS.WritableStream}} [streams]
 * @returns {import('../application/ports.js').Prompter & {close(): void}}
 */
export function createReadlinePrompter({ input = process.stdin, output = process.stdout } = {}) {
  const rl = createInterface({ input, terminal: false });
  /** @type {string[]} */
  const lines = [];
  /** @type {{resolve:(line:string)=>void, reject:(error:Error)=>void}[]} */
  const waiting = [];
  let ended = false;
  rl.on('line', (line) => {
    const waiter = waiting.shift();
    if (waiter) waiter.resolve(line);
    else lines.push(line);
  });
  rl.on('close', () => {
    ended = true;
    for (const waiter of waiting.splice(0)) waiter.reject(new InputEndedError());
  });
  return {
    ask(question) {
      output.write(`${question} `);
      const line = lines.shift();
      if (line !== undefined) return Promise.resolve(line);
      if (ended) return Promise.reject(new InputEndedError());
      return new Promise((resolve, reject) => waiting.push({ resolve, reject }));
    },
    close: () => rl.close(),
  };
}
