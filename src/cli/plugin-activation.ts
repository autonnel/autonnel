import { existsSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { coreSourceLoaderPlugins, loadPlugins } from '../integration/load-plugins-module';
import { isOssCheckout } from './checkout';
import { detectDeployTargets, renderNextSteps } from './next-steps';
import { readManifest, upsertItem, writeManifestAndModule, type ManifestItem } from './plugin-manifest';
import type { PluginTable } from './plugin-tables';
import { runSchemaSync } from './schema-sync';

export const DEFAULT_CLI_FILE = fileURLToPath(import.meta.url);

export interface ProbeResult {
  hasSchema: boolean;
  via: 'load' | 'scan';
}

export type ProbeHasSchema = (root: string, dir: string, factory: string, log: (m: string) => void) => Promise<ProbeResult>;

function canonical(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    const parent = dirname(p);
    return parent === p ? p : join(canonical(parent), basename(p));
  }
}

// A published CLI would compose against its own bundled core schema, not the checkout's.
export function isPublishedCliInCheckout(root: string, cliFile: string): boolean {
  if (!isOssCheckout(root)) return false;
  return !canonical(cliFile).startsWith(canonical(join(root, 'src', 'cli')) + sep);
}

function sourceMentionsSchema(dir: string): boolean {
  if (!existsSync(dir)) return false;
  return readdirSync(dir, { withFileTypes: true }).some((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name !== 'node_modules' && sourceMentionsSchema(path);
    return /\.[cm]?[jt]sx?$/.test(entry.name) && readFileSync(path, 'utf8').includes('schemaExtension');
  });
}

// Imports the pack by path so this works before `pnpm install` links it into node_modules.
export async function probePackHasSchema(
  root: string,
  dir: string,
  factory: string,
  log: (m: string) => void,
): Promise<ProbeResult> {
  const probe = join(root, `.autonnel-probe-${process.pid}-${Date.now()}.ts`);
  const spec = `./packages/${dir}/src/index.ts`;
  const importLine = factory === 'default' ? `import plugin from '${spec}';` : `import { ${factory} as plugin } from '${spec}';`;
  writeFileSync(probe, `${importLine}\nexport function createPlugins() {\n  return [plugin()];\n}\n`);
  try {
    const plugins = await loadPlugins(root, probe, coreSourceLoaderPlugins());
    return { hasSchema: plugins.some((p) => Boolean(p?.schemaExtension)), via: 'load' };
  } catch (err) {
    log(`Could not load the plugin to inspect it (${(err as Error).message}); scanning its source instead.`);
    return { hasSchema: sourceMentionsSchema(join(root, 'packages', dir, 'src')), via: 'scan' };
  } finally {
    rmSync(probe, { force: true });
  }
}

// Before `pnpm install` the new package is not linked yet, so composing can fail here; every
// dev / build / db:push runs schema:sync again.
export async function syncSchemaOrDefer(
  root: string,
  log: (m: string) => void,
  rerunsOn = 'pnpm db:push, dev and build',
): Promise<void> {
  try {
    await runSchemaSync(root);
  } catch (err) {
    log(`Schema sync deferred (${(err as Error).message}). It runs again on ${rerunsOn}.`);
  }
}

export function printNextSteps(
  root: string,
  hasSchema: boolean,
  action: 'install' | 'uninstall',
  log: (m: string) => void,
  removedTables?: PluginTable[],
): void {
  log('');
  log('Next steps:');
  for (const line of renderNextSteps({ targets: detectDeployTargets(root), hasSchema, action, removedTables })) {
    log(`  ${line}`);
  }
}

export async function activateInCheckout(
  root: string,
  item: Omit<ManifestItem, 'hasSchema'>,
  probe: ProbeHasSchema,
  log: (m: string) => void,
): Promise<void> {
  const { hasSchema } = await probe(root, item.dir, item.factory, log);
  writeManifestAndModule(root, upsertItem(readManifest(root), { ...item, hasSchema }));
  await syncSchemaOrDefer(root, log);
  printNextSteps(root, hasSchema, 'install', log);
}
