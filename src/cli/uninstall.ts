import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readManifest, removeItem, writeManifestAndModule } from './plugin-manifest.js';
import { readPackTables } from './plugin-tables.js';
import { DEFAULT_CLI_FILE, isPublishedCliInCheckout, printNextSteps, syncSchemaOrDefer } from './plugin-activation.js';

export interface RunUninstallDeps {
  consumerRoot: string;
  log?: (m: string) => void;
  cliFile?: string;
}

function removeConsumerDependency(root: string, name: string): void {
  const pkgPath = join(root, 'package.json');
  if (!existsSync(pkgPath)) return;
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { dependencies?: Record<string, string> };
  if (!pkg.dependencies || !(name in pkg.dependencies)) return;
  delete pkg.dependencies[name];
  writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
}

export async function runUninstallWith(args: string[], deps: RunUninstallDeps): Promise<boolean> {
  const log = deps.log ?? ((m: string) => process.stdout.write(m + '\n'));
  const root = deps.consumerRoot;
  const item = args.find((a) => !a.startsWith('--'));
  if (!item) {
    log('Usage: pnpm autonnel uninstall <item>');
    return false;
  }
  if (isPublishedCliInCheckout(root, deps.cliFile ?? DEFAULT_CLI_FILE)) {
    log(`This is an Autonnel source checkout. Run: pnpm autonnel uninstall ${item}`);
    return false;
  }

  const manifest = readManifest(root);
  const slug = manifest.items.find((i) => i.slug === item || i.packageName === item)?.slug;
  const { manifest: next, removed } = removeItem(manifest, slug ?? item);
  if (!removed) {
    log(`"${item}" is not installed.`);
    return false;
  }

  const packDir = join(root, 'packages', removed.dir);
  const removedTables = removed.hasSchema ? readPackTables(packDir) : undefined;
  writeManifestAndModule(root, next);
  removeConsumerDependency(root, removed.packageName);
  rmSync(packDir, { recursive: true, force: true });
  await syncSchemaOrDefer(root, log, 'pnpm dev and pnpm build');

  log(`Removed ${removed.packageName} from packages/${removed.dir}`);
  printNextSteps(root, removed.hasSchema, 'uninstall', log, removedTables);
  return true;
}

export async function runUninstall(args: string[]): Promise<void> {
  const { resolveConsumerRoot } = await import('./index.js');
  const ok = await runUninstallWith(args, { consumerRoot: resolveConsumerRoot() });
  if (!ok) process.exit(1);
}
