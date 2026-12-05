import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ConfigMissingError } from '../../src/application/errors.js';
import { ConfigError } from '../../src/domain/config.js';
import { createFileConfigStore } from '../../src/infrastructure/fileConfigStore.js';
import { makeConfig } from '../support/config.js';

const dir = mkdtempSync(join(tmpdir(), 'garaje-config-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('createFileConfigStore', () => {
  it('reports a missing file', () => {
    const store = createFileConfigStore(join(dir, 'missing.json'));
    expect(store.exists()).toBe(false);
    expect(() => store.load()).toThrow(ConfigMissingError);
  });

  it('saves pretty JSON with mode 0600, creating the directory, and loads it back', () => {
    const path = join(dir, 'nested', 'config.json');
    const store = createFileConfigStore(path);
    const config = makeConfig();
    store.save(config);
    expect(store.exists()).toBe(true);
    expect(store.load()).toEqual(config);
    const text = readFileSync(path, 'utf8');
    expect(text).toBe(`${JSON.stringify(config, null, 2)}\n`);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it('tightens the mode of an existing file', () => {
    const path = join(dir, 'loose.json');
    writeFileSync(path, '{}', { mode: 0o644 });
    createFileConfigStore(path).save(makeConfig());
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it('reports a path that cannot be read as a file', () => {
    const path = join(dir, 'a-directory');
    mkdirSync(path);
    expect(() => createFileConfigStore(path).load()).toThrow(new ConfigError(['config file: cannot be read']));
  });

  it('never writes an invalid configuration', () => {
    const path = join(dir, 'invalid-save.json');
    const store = createFileConfigStore(path);
    expect(() => store.save({ baseUrl: 'http://x' })).toThrow(ConfigError);
    expect(store.exists()).toBe(false);
  });

  it.each([
    ['not json', ['config file: not valid JSON']],
    ['{"baseUrl": 5}', null],
  ])('rejects invalid content %s', (content, problems) => {
    const path = join(dir, 'bad.json');
    writeFileSync(path, content);
    try {
      createFileConfigStore(path).load();
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      if (problems) expect(/** @type {ConfigError} */ (error).problems).toEqual(problems);
    }
  });
});
