import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { composePluginSchema } from '@/lib/plugins/schema-extension';
import { coreSourceLoaderPlugins, loadPlugins } from '../integration/load-plugins-module';
import { isOssCheckout } from './checkout';

interface ComposeOptions {
  pluginsModule: string;
  outDir: string;
}

function parseArgs(args: string[]): ComposeOptions {
  const opts: ComposeOptions = { pluginsModule: 'src/plugins.ts', outDir: 'prisma/schema' };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--plugins') opts.pluginsModule = args[++i];
    else if (args[i] === '--out') opts.outDir = args[++i];
    else throw new Error(`unknown option ${args[i]}`);
  }
  return opts;
}

export function readCoreSchema(): string {
  return readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../prisma/schema.prisma'), 'utf8');
}

export async function runSchemaCompose(args: string[], root = process.cwd()): Promise<void> {
  const opts = parseArgs(args);
  const plugins = await loadPlugins(root, opts.pluginsModule, isOssCheckout(root) ? coreSourceLoaderPlugins() : []);
  const fragments = plugins
    .filter((p) => p.schemaExtension)
    .map((p) => ({ pluginName: p.name, schema: p.schemaExtension! }));
  const files = composePluginSchema(readCoreSchema(), fragments);

  const outDir = resolve(root, opts.outDir);
  mkdirSync(outDir, { recursive: true });
  for (const stale of readdirSync(outDir).filter((f) => f.endsWith('.prisma') && !(f in files))) {
    rmSync(join(outDir, stale));
  }
  for (const [name, content] of Object.entries(files)) writeFileSync(join(outDir, name), content);

  const names = fragments.map((f) => f.pluginName);
  process.stdout.write(
    `schema:compose wrote ${Object.keys(files).length} file(s) to ${opts.outDir}` +
      (names.length ? ` (plugin schemas: ${names.join(', ')})\n` : ' (no plugin schemas)\n'),
  );
}
