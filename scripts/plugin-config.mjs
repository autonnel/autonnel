// Plain JS so the astro configs and prisma.config.ts can load it without a TS loader.
// Mirrors readManifest / constants in src/cli/plugin-manifest.ts.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const MANIFEST_FILE = 'autonnel.plugins.json';
const PLUGINS_MODULE_FILE = 'autonnel.plugins.ts';

export function readPluginManifest(root) {
  const file = join(root, MANIFEST_FILE);
  if (!existsSync(file)) return { items: [] };
  const parsed = JSON.parse(readFileSync(file, 'utf8'));
  return { items: Array.isArray(parsed?.items) ? parsed.items : [] };
}

export function prismaSchemaPath(root) {
  return readPluginManifest(root).items.some((i) => i.hasSchema) ? 'prisma/composed' : 'prisma/schema.prisma';
}

export function ossPluginsOptions(root) {
  const { items } = readPluginManifest(root);
  return {
    pluginsModule: join(root, PLUGINS_MODULE_FILE),
    coreFromSource: true,
    pluginPackageNames: items.map((i) => i.packageName),
    pluginPackageDirs: items.map((i) => join(root, 'packages', i.dir)),
  };
}
