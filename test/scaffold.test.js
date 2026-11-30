import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

test('package.json declares an ES module package', () => {
  const pkg = JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
  );
  expect(pkg.type).toBe('module');
});
