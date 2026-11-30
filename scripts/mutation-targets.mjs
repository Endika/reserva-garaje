#!/usr/bin/env node
// Comma-separated logic files a pull request must leave without surviving mutants: every
// changed source file Stryker is configured to mutate, plus the source behind every changed
// test. A changed test that maps to no single source, or a changed test helper, selects the
// whole configured set: several tests here cover more than one module.
import { execFileSync } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';

const base = process.argv[2];
if (!base) {
  console.error('usage: mutation-targets.mjs <base-ref>');
  process.exit(64);
}

const patterns = JSON.parse(readFileSync('stryker.config.json', 'utf8')).mutate;
const excluded = new Set(patterns.filter((p) => p.startsWith('!')).flatMap((p) => globSync(p.slice(1))));
const mutable = patterns
  .filter((p) => !p.startsWith('!'))
  .flatMap((p) => globSync(p))
  .filter((file) => !excluded.has(file))
  .sort();

// A deleted test counts too: removing it can leave its source with surviving mutants.
const changed = execFileSync('git', ['diff', '--name-only', '--diff-filter=AMRD', `${base}...HEAD`, '--', 'src', 'test'], {
  encoding: 'utf8',
})
  .split('\n')
  .filter(Boolean);

const targets = new Set();
let everything = false;
for (const file of changed) {
  if (file.startsWith('src/')) {
    if (mutable.includes(file)) targets.add(file);
  } else if (file.endsWith('.test.js')) {
    const source = `${basename(file, '.test.js')}.js`;
    const matches = mutable.filter((candidate) => basename(candidate) === source);
    if (matches.length === 1) targets.add(matches[0]);
    else everything = true;
  } else {
    everything = true;
  }
}

console.log((everything ? mutable : [...targets].sort()).join(','));
