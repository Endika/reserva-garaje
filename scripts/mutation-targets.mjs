#!/usr/bin/env node
// Comma-separated logic files a pull request must leave without surviving mutants: every
// changed source file Stryker is configured to mutate, plus the source behind every changed
// test. tests/<path>/X.test.js is the test of src/<path>/X.js. A changed test whose source is
// not configured, or a changed test helper, selects the whole configured set.
import { execFileSync } from 'node:child_process'
import { globSync, readFileSync } from 'node:fs'

const base = process.argv[2]
if (!base) {
  console.error('usage: mutation-targets.mjs <base-ref>')
  process.exit(64)
}

const patterns = JSON.parse(readFileSync('stryker.config.json', 'utf8')).mutate
const excluded = new Set(
  patterns.filter((p) => p.startsWith('!')).flatMap((p) => globSync(p.slice(1))),
)
const mutable = patterns
  .filter((p) => !p.startsWith('!'))
  .flatMap((p) => globSync(p))
  .filter((file) => !excluded.has(file))
  .sort()

// A deleted test counts too: removing it can leave its source with surviving mutants. A pure
// rename (R100) changes no behavior, so a test that only moved selects nothing.
const changed = execFileSync(
  'git',
  [
    'diff',
    '--name-status',
    '--find-renames',
    '--diff-filter=AMRD',
    `${base}...HEAD`,
    '--',
    'src',
    'tests',
  ],
  { encoding: 'utf8' },
)
  .split('\n')
  .filter(Boolean)
  .map((line) => line.split('\t'))
  .filter(([status]) => status !== 'R100')
  .map((fields) => fields.at(-1))

const targets = new Set()
let everything = false
for (const file of changed) {
  if (file.startsWith('src/')) {
    if (mutable.includes(file)) targets.add(file)
  } else if (file.startsWith('tests/') && file.endsWith('.test.js')) {
    const source = `src/${file.slice('tests/'.length, -'.test.js'.length)}.js`
    if (mutable.includes(source)) targets.add(source)
    else everything = true
  } else {
    everything = true
  }
}

console.log((everything ? mutable : [...targets].sort()).join(','))
