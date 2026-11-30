import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { printable } from '../domain/text.js';

/**
 * @param {string} dir
 * @param {import('../application/ports.js').Clock} clock
 * @param {{write(text:string):unknown}} [out]
 * @returns {import('../application/ports.js').Logger}
 */
export function createFileLogger(dir, clock, out = process.stdout) {
  return {
    info(message) {
      const iso = new Date(clock.now()).toISOString();
      const line = `[${iso}] ${printable(message)}`;
      out.write(`${line}\n`);
      try {
        mkdirSync(dir, { recursive: true });
        appendFileSync(join(dir, `${iso.slice(0, 10)}.log`), `${line}\n`);
      } catch {
        // An unwritable log must not stop a booking; the line is already on stdout.
      }
    },
  };
}
