import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createFileLogger } from '../src/infrastructure/fileLogger.js';
import { createFakeClock } from './support/fakes.js';

const root = mkdtempSync(join(tmpdir(), 'garaje-logs-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('createFileLogger', () => {
  it('appends timestamped lines to the file of the UTC day, creating the directory', () => {
    const dir = join(root, 'logs');
    const clock = createFakeClock(Date.parse('2026-12-02T23:59:58Z'));
    /** @type {string[]} */
    const printed = [];
    const logger = createFileLogger(dir, clock, { write: (text) => printed.push(text) });
    logger.info('first');
    clock.advance(2000);
    logger.info('second');
    expect(printed).toEqual(['[2026-12-02T23:59:58.000Z] first\n', '[2026-12-03T00:00:00.000Z] second\n']);
    expect(readFileSync(join(dir, '2026-12-02.log'), 'utf8')).toBe('[2026-12-02T23:59:58.000Z] first\n');
    expect(readFileSync(join(dir, '2026-12-03.log'), 'utf8')).toBe('[2026-12-03T00:00:00.000Z] second\n');
  });

  it('still prints the line when the log file cannot be written', () => {
    const blocker = join(root, 'a-file');
    writeFileSync(blocker, 'x');
    /** @type {string[]} */
    const printed = [];
    const logger = createFileLogger(join(blocker, 'logs'), createFakeClock(Date.parse('2026-12-02T10:00:00Z')), { write: (text) => printed.push(text) });
    expect(() => logger.info('hello')).not.toThrow();
    expect(printed).toEqual(['[2026-12-02T10:00:00.000Z] hello\n']);
  });
});
