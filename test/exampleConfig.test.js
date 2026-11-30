import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parseConfig } from '../src/domain/config.js';

it('ships an example configuration that is valid as written', () => {
  const example = JSON.parse(readFileSync(new URL('../config.example.json', import.meta.url), 'utf8'));
  expect(parseConfig(example)).toEqual(example);
});
