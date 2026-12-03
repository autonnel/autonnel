#!/usr/bin/env node

import { copyFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = resolve(repoRoot, '../autonnel-skills/self-hosted-funnel-launch/SKILL.md');
const target = resolve(repoRoot, 'public/SKILL.md');

if (existsSync(source)) {
  copyFileSync(source, target);
  console.log(`sync-skill: ${source} -> public/SKILL.md`);
} else {
  console.log('sync-skill: ../autonnel-skills not found, keeping the committed public/SKILL.md');
}
