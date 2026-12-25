#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, readdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');

const REQUIRED = [
  'dist/integration/index.js',
  'dist/integration/index.d.ts',
  'dist/integration/plugins-integration.js',
  'dist/integration/plugins-integration.d.ts',
  'dist/cli/index.js',
  'dist/lib/hooks/index.js',
  'dist/lib/tenant/index.js',
  'dist/lib/api-helpers.js',
  // Built-in agent guides: index.js globs the .md files next to it.
  'dist/lib/agent/guides/overview.md',
];

spawnSync('node', ['scripts/sync-skill.mjs'], { cwd: repoRoot, stdio: 'inherit' });

const result = spawnSync(
  'npx',
  ['tsc', '-p', 'tsconfig.build.json'],
  { cwd: repoRoot, stdio: 'inherit', shell: true }
);

// tsc emits only JS; copy the agent guides that guides/index.js loads with import.meta.glob.
const guidesSrc = resolve(repoRoot, 'src/lib/agent/guides');
for (const file of readdirSync(guidesSrc).filter((f) => f.endsWith('.md'))) {
  cpSync(resolve(guidesSrc, file), resolve(repoRoot, 'dist/lib/agent/guides', file));
}

const missing = REQUIRED.filter((p) => !existsSync(resolve(repoRoot, p)));
if (missing.length > 0) {
  console.error('\nbuild:package failed — missing expected output files:');
  for (const m of missing) console.error(`  - ${m}`);
  process.exit(1);
}

if (result.status !== 0) {
  console.warn('\nbuild:package: tsc exited with errors but all required outputs were emitted.');
  console.warn('Run `npx tsc -p tsconfig.build.json` to inspect the errors.');
}

const fixResult = spawnSync(
  'node',
  ['scripts/fix-esm-extensions.mjs'],
  { cwd: repoRoot, stdio: 'inherit', shell: true }
);
if (fixResult.status !== 0) {
  console.error('build:package: fix-esm-extensions failed');
  process.exit(1);
}

console.log('\nbuild:package: dist artifacts emitted.');
