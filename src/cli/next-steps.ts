import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { PluginTable } from './plugin-tables';

export type DeployTarget = 'workers' | 'docker' | 'node';

export function detectDeployTargets(root: string): DeployTarget[] {
  const targets: DeployTarget[] = [];
  if (existsSync(join(root, 'wrangler.toml')) || existsSync(join(root, 'wrangler.toml.template'))) targets.push('workers');
  if (existsSync(join(root, 'docker-compose.yml'))) targets.push('docker');
  targets.push('node');
  return targets;
}

const TARGET_LINES: Record<DeployTarget, string[]> = {
  node: ['Node: pnpm build && pnpm start'],
  workers: ['Workers: pnpm deploy:cf'],
  docker: [
    'Docker: docker compose -f docker-compose.yml -f docker-compose.build.yml up --build',
    'No pnpm on this machine? docker run --rm -v "$PWD":/app -w /app node:22 npx pnpm@10.11.1 install --lockfile-only',
  ],
};

const TARGET_ORDER: DeployTarget[] = ['node', 'workers', 'docker'];

function dbPushLine(targets: DeployTarget[]): string {
  if (!targets.includes('docker')) return 'pnpm db:push';
  const label = (['node', 'workers'] as const)
    .filter((t) => targets.includes(t))
    .map((t) => (t === 'node' ? 'Node' : 'Workers'))
    .join('/');
  return `${label}: pnpm db:push (Docker applies the schema through the compose schema service)`;
}

function leftoverTableLines(tables: PluginTable[] | undefined): string[] {
  const lines = [
    "The plugin's database tables were left in place. Drop them manually if you no longer need the data.",
    'Until they are dropped, prisma db push refuses to run because it would delete their data: pnpm db:push fails on Node and Workers, and the Docker compose schema service fails, so the app never starts.',
  ];
  if (tables === undefined) return lines;
  if (tables.length === 0) return [...lines, "Could not read the table names; see the models in the plugin's schemaExtension."];
  return [...lines, `Tables to drop: ${tables.map((t) => `${t.table} (model ${t.model})`).join(', ')}`];
}

// After uninstall, db:push would try to drop the removed plugin's tables, so it is only suggested on install.
export function renderNextSteps(opts: {
  targets: DeployTarget[];
  hasSchema: boolean;
  action: 'install' | 'uninstall';
  removedTables?: PluginTable[];
}): string[] {
  const lines = ['pnpm install'];
  if (opts.hasSchema && opts.action === 'install') lines.push(dbPushLine(opts.targets));
  for (const target of TARGET_ORDER) if (opts.targets.includes(target)) lines.push(...TARGET_LINES[target]);
  if (opts.hasSchema && opts.action === 'uninstall') lines.push(...leftoverTableLines(opts.removedTables));
  return lines;
}
