import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { ConfigMissingError } from '../application/errors.js';
import { ConfigError, parseConfig } from '../domain/config.js';

/** @param {string} path */
export function createFileConfigStore(path) {
  return {
    exists: () => existsSync(path),

    load() {
      if (!existsSync(path)) throw new ConfigMissingError(`No configuration file at ${path}`);
      let raw;
      try {
        raw = JSON.parse(readFileSync(path, 'utf8'));
      } catch {
        throw new ConfigError(['config file: not valid JSON']);
      }
      return parseConfig(raw);
    },

    /** @param {unknown} config */
    save(config) {
      const valid = parseConfig(config);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, `${JSON.stringify(valid, null, 2)}\n`, { mode: 0o600 });
      chmodSync(path, 0o600);
    },
  };
}
