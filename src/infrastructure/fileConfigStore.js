import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { ConfigMissingError } from '../application/errors.js';
import { ConfigError, parseConfig } from '../domain/config.js';
import { writeFileSecure } from './secureWrite.js';

/** @param {string} path */
export function createFileConfigStore(path) {
  return {
    path,
    exists: () => existsSync(path),

    load() {
      if (!existsSync(path)) throw new ConfigMissingError(`No configuration file at ${path}`);
      /** @type {string} */
      let text;
      try {
        text = readFileSync(path, 'utf8');
      } catch {
        throw new ConfigError(['config file: cannot be read']);
      }
      /** @type {unknown} */
      let raw;
      try {
        raw = JSON.parse(text);
      } catch {
        throw new ConfigError(['config file: not valid JSON']);
      }
      return parseConfig(raw);
    },

    /** @param {unknown} config */
    save(config) {
      const valid = parseConfig(config);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSecure(path, `${JSON.stringify(valid, null, 2)}\n`);
    },
  };
}
