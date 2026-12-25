import { readFileSync, writeFileSync, existsSync, rmSync, mkdirSync, cpSync, renameSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import {
  MarketplaceClient,
  MarketplaceError,
  readCredentials,
} from './marketplace-client.js';
import { getEntitlements } from './orders.js';
import {
  sha256,
  unzipToDir,
  validateExtractedPack,
  packageDirName,
  addFileDependency,
  conflictingDependency,
  renderIntegrationSnippet,
  type ConsumerPackageJson,
} from './pack-install.js';
import { isOssCheckout, resolveInstalledAutonnelVersion } from './checkout.js';
import {
  DEFAULT_CLI_FILE,
  activateInCheckout,
  isPublishedCliInCheckout,
  probePackHasSchema,
  type ProbeHasSchema,
} from './plugin-activation.js';
import { sanitizeExtractedPack } from './pack-sanitize.js';

interface InstallArgs {
  base?: string;
  item?: string;
  version?: string;
  fromDir?: string;
}

function parseArgs(args: string[]): InstallArgs {
  const out: InstallArgs = {};
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--base' && args[i + 1]) out.base = args[++i];
    else if (args[i].startsWith('--base=')) out.base = args[i].slice('--base='.length);
    else if (args[i] === '--version' && args[i + 1]) out.version = args[++i];
    else if (args[i].startsWith('--version=')) out.version = args[i].slice('--version='.length);
    else if (args[i] === '--from-dir' && args[i + 1]) out.fromDir = args[++i];
    else if (args[i].startsWith('--from-dir=')) out.fromDir = args[i].slice('--from-dir='.length);
    else positional.push(args[i]);
  }
  out.item = positional[0];
  return out;
}

// A consumer may keep astro.config.mjs OR astro.config.cloudflare.mjs (deploy-example
// ships both). We never AST-rewrite the build-time config graph; we just tailor the
// printed instruction to whichever file(s) exist.
function detectAstroConfigs(consumerRoot: string): string[] {
  return ['astro.config.mjs', 'astro.config.cloudflare.mjs', 'astro.config.ts'].filter((f) =>
    existsSync(join(consumerRoot, f)),
  );
}

export interface RunInstallDeps {
  consumerRoot: string;
  client?: MarketplaceClient;
  log?: (msg: string) => void;
  fetchImpl?: (url: string) => Promise<{ ok: boolean; status: number; arrayBuffer(): Promise<ArrayBuffer> }>;
  consumerAutonnelVersion?: string | null;
  cliFile?: string;
  probeHasSchema?: ProbeHasSchema;
}

interface StagedPack {
  slug: string;
  dirName: string;
  version: string;
}

function stagingDir(root: string, dirName: string): string {
  return join(root, 'packages', `.${dirName}.staging`);
}

function dirNameOrNull(name: string, log: (m: string) => void): string | null {
  try {
    return packageDirName(name);
  } catch (err) {
    log((err as Error).message);
    return null;
  }
}

function freshDir(dir: string): void {
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
}

function stageFromDir(root: string, item: string, fromDir: string, log: (m: string) => void): StagedPack | null {
  const source = resolve(root, fromDir);
  if (!existsSync(join(source, 'package.json'))) {
    log(`No package.json in ${source}.`);
    return null;
  }
  const dirName = dirNameOrNull(item, log);
  if (!dirName) return null;
  const staging = stagingDir(root, dirName);
  freshDir(staging);
  cpSync(source, staging, { recursive: true, filter: (path) => basename(path) !== 'node_modules' });
  const pkg = JSON.parse(readFileSync(join(staging, 'package.json'), 'utf8')) as { version?: unknown };
  return { slug: item, dirName, version: typeof pkg.version === 'string' ? pkg.version : '0.0.0' };
}

async function stageFromMarketplace(
  parsed: InstallArgs & { item: string },
  deps: RunInstallDeps,
  log: (m: string) => void,
): Promise<StagedPack | null> {
  const client = deps.client ?? new MarketplaceClient({ base: parsed.base });
  const creds = readCredentials(deps.consumerRoot);
  const entitlements = await getEntitlements(creds, client);
  if (!entitlements.ok) {
    log(entitlements.message ?? 'Run: npx autonnel authorize');
    return null;
  }

  const owned = (entitlements.items ?? []).find(
    (e) => e.item === parsed.item || e.slug === parsed.item,
  );
  if (!owned) {
    log(`You have not purchased "${parsed.item}".`);
    log('Run `npx autonnel orders` to see what you own, or buy it on the marketplace.');
    return null;
  }

  let download;
  try {
    download = await client.requestDownloadUrl(creds!.accessToken, {
      item: parsed.item,
      version: parsed.version,
    });
  } catch (err) {
    const status = err instanceof MarketplaceError ? err.status : undefined;
    if (status === 403) log('You are not entitled to download this item.');
    else if (status === 404) log('No built artifact exists for the requested version.');
    else if (status === 503) log('The marketplace download service is currently unavailable.');
    else log(`Download request failed: ${(err as Error).message}`);
    return null;
  }

  log(`Downloading ${parsed.item}@${download.version}...`);
  const fetchImpl =
    deps.fetchImpl ?? ((url: string) => fetch(url) as Promise<Response>);
  const res = await fetchImpl(download.url);
  if (!res.ok) {
    log(`Download failed (HTTP ${res.status}).`);
    return null;
  }
  const buf = Buffer.from(await res.arrayBuffer());

  // Verify integrity BEFORE extracting: never write attacker-controlled bytes to disk.
  const actual = sha256(buf);
  if (actual !== download.sha256) {
    log('Integrity check failed: the downloaded archive does not match its expected sha256.');
    return null;
  }

  const dirName = dirNameOrNull(owned.item ?? owned.slug, log);
  if (!dirName) return null;
  const staging = stagingDir(deps.consumerRoot, dirName);
  freshDir(staging);
  try {
    unzipToDir(buf, staging);
  } catch (err) {
    rmSync(staging, { recursive: true, force: true });
    log(`Extraction failed: ${(err as Error).message}`);
    return null;
  }
  return { slug: owned.slug ?? parsed.item, dirName, version: download.version };
}

export async function runInstallWith(args: string[], deps: RunInstallDeps): Promise<boolean> {
  const parsed = parseArgs(args);
  const log = deps.log ?? ((m: string) => process.stdout.write(m + '\n'));
  const root = deps.consumerRoot;

  if (!parsed.item) {
    const runner = isOssCheckout(root) ? 'pnpm autonnel' : 'npx autonnel';
    log(`Usage: ${runner} install <item> [--version <v>]`);
    return false;
  }
  const item = parsed.item;
  if (isPublishedCliInCheckout(root, deps.cliFile ?? DEFAULT_CLI_FILE)) {
    log(`This is an Autonnel source checkout. Run: pnpm autonnel install ${item}`);
    return false;
  }
  if (parsed.fromDir !== undefined && process.env.AUTONNEL_INSTALL_LOCAL !== '1') {
    log('--from-dir is for local testing only');
    return false;
  }

  const staged = parsed.fromDir !== undefined
    ? stageFromDir(root, item, parsed.fromDir, log)
    : await stageFromMarketplace({ ...parsed, item }, deps, log);
  if (!staged) return false;
  const staging = stagingDir(root, staged.dirName);

  const installedVersion =
    deps.consumerAutonnelVersion !== undefined
      ? deps.consumerAutonnelVersion
      : resolveInstalledAutonnelVersion(root);
  if (!installedVersion) {
    rmSync(staging, { recursive: true, force: true });
    log('Could not resolve the installed autonnel version (checkout package.json or node_modules/autonnel/package.json).');
    log('Run `pnpm install` in this project first, then retry.');
    return false;
  }

  const validation = validateExtractedPack(staging, installedVersion);
  if (!validation.ok) {
    rmSync(staging, { recursive: true, force: true });
    log('The downloaded pack failed validation:');
    for (const e of validation.errors) log(`  - ${e}`);
    return false;
  }

  const packageName = validation.packageName ?? item;
  const consumerPkg = readConsumerPackage(root);
  const conflict = consumerPkg ? conflictingDependency(consumerPkg, packageName) : null;
  if (conflict !== null) {
    rmSync(staging, { recursive: true, force: true });
    log(`package.json already depends on ${packageName} (${conflict}). Remove that dependency before installing this pack.`);
    return false;
  }

  const checkout = isOssCheckout(root);
  if (checkout) for (const note of sanitizeExtractedPack(staging)) log(`Adjusted pack: ${note}`);

  const destDir = join(root, 'packages', staged.dirName);
  rmSync(destDir, { recursive: true, force: true });
  renameSync(staging, destDir);

  const factory = validation.factory ?? 'default';
  mergeConsumerDependency(root, packageName, `file:./packages/${staged.dirName}`, log);

  log('');
  log(`Installed ${packageName}@${staged.version} into packages/${staged.dirName}`);

  if (checkout) {
    await activateInCheckout(
      root,
      { slug: staged.slug, packageName, version: staged.version, dir: staged.dirName, factory },
      deps.probeHasSchema ?? probePackHasSchema,
      log,
    );
    return true;
  }

  log('');
  log('Add this to your astro.config to enable the pack:');
  log('');
  log(renderIntegrationSnippet([{ packageName, factory }]));
  log('');

  const configs = detectAstroConfigs(root);
  if (configs.length > 1) {
    log(`Apply the same change to each config file: ${configs.join(', ')}`);
    log('');
  } else if (configs.length === 1) {
    log(`Edit: ${configs[0]}`);
    log('');
  }
  log('Next: pnpm install && npm run build');
  return true;
}

function readConsumerPackage(root: string): ConsumerPackageJson | null {
  try {
    return JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as ConsumerPackageJson;
  } catch {
    return null;
  }
}

function mergeConsumerDependency(
  consumerRoot: string,
  name: string,
  fileSpec: string,
  log: (msg: string) => void,
): void {
  const pkgPath = join(consumerRoot, 'package.json');
  if (!existsSync(pkgPath)) {
    log('Warning: consumer package.json not found; skipping dependency merge.');
    return;
  }
  let pkg: ConsumerPackageJson;
  try {
    pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as ConsumerPackageJson;
  } catch {
    log('Warning: consumer package.json is not valid JSON; skipping dependency merge.');
    return;
  }
  const changed = addFileDependency(pkg, name, fileSpec);
  if (changed) {
    writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
  }
}

export async function runInstall(args: string[]): Promise<void> {
  const { resolveConsumerRoot } = await import('./index.js');
  const consumerRoot = resolveConsumerRoot();
  const ok = await runInstallWith(args, { consumerRoot });
  if (!ok) process.exit(1);
}
