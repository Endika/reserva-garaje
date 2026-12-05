import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { writeFileSecure } from '../../src/infrastructure/secureWrite.js';

const dir = mkdtempSync(join(tmpdir(), 'garaje-secure-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** @param {string} name */
const fresh = (name) => {
  const folder = join(dir, name);
  mkdirSync(folder);
  return folder;
};

describe('writeFileSecure', () => {
  it('creates a new file with mode 0600 and leaves no temp file', () => {
    const folder = fresh('new');
    writeFileSecure(join(folder, 's.json'), 'secret');
    expect(readFileSync(join(folder, 's.json'), 'utf8')).toBe('secret');
    expect(statSync(join(folder, 's.json')).mode & 0o777).toBe(0o600);
    expect(readdirSync(folder)).toEqual(['s.json']);
  });

  it('replaces a loose existing file with a 0600 one', () => {
    const folder = fresh('loose');
    const target = join(folder, 's.json');
    writeFileSync(target, 'old');
    chmodSync(target, 0o666);
    writeFileSecure(target, 'new');
    expect(readFileSync(target, 'utf8')).toBe('new');
    expect(statSync(target).mode & 0o777).toBe(0o600);
    expect(readdirSync(folder)).toEqual(['s.json']);
  });

  it('keeps the old content and leaves no temp file when writing fails', () => {
    const folder = fresh('write-fails');
    const target = join(folder, 's.json');
    writeFileSync(target, 'old');
    expect(() => writeFileSecure(target, /** @type {any} */ (123))).toThrow(TypeError);
    expect(readFileSync(target, 'utf8')).toBe('old');
    expect(readdirSync(folder)).toEqual(['s.json']);
  });

  it('leaves no temp file when the replacement fails', () => {
    const folder = fresh('rename-fails');
    const target = join(folder, 'taken');
    mkdirSync(join(target, 'inner'), { recursive: true });
    expect(() => writeFileSecure(target, 'x')).toThrow();
    expect(readdirSync(folder)).toEqual(['taken']);
  });

  it('refuses to reuse a temp file that already exists', () => {
    const folder = fresh('exists');
    const target = join(folder, 's.json');
    const temp = `${target}.${process.pid}.tmp`;
    writeFileSync(temp, 'other');
    writeFileSync(target, 'old');
    expect(() => writeFileSecure(target, 'new')).toThrow(/EEXIST/);
    expect(readFileSync(temp, 'utf8')).toBe('other');
    expect(readFileSync(target, 'utf8')).toBe('old');
  });
});
