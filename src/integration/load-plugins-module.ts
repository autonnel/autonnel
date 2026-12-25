import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AutonnelPlugin } from '@/lib/plugins/types';
import { CORE_SRC_DIR, coreAtAlias } from './cloudflare-base';
import { coreSelfResolver } from './core-self-resolver';

// Astro may evaluate the config (and so this file) in a Vite module runner that is closed before
// the integration hooks run; a runner-transformed import() would then fail, a native one does not.
// Vitest's vm context has no native dynamic import, so fall back to the transformed one there.
const nativeImport = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<any>;

async function importOutsideRunner(href: string): Promise<any> {
  try {
    return await nativeImport(href);
  } catch (err) {
    if ((err as { code?: string }).code !== 'ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING') throw err;
    return import(/* @vite-ignore */ href);
  }
}

// The plugins module is bundler-style TS (extensionless imports, linked workspace packages), so it is
// loaded through the consumer's own Vite rather than Node.
async function loadVite(root: string): Promise<{ runnerImport: (id: string, config?: object) => Promise<{ module: any }> }> {
  const consumer = createRequire(join(root, 'package.json'));
  let entry: string;
  try {
    entry = consumer.resolve('vite');
  } catch {
    entry = createRequire(consumer.resolve('astro/package.json')).resolve('vite');
  }
  return importOutsideRunner(pathToFileURL(entry).href);
}

// Source checkout: `autonnel/*` would resolve to the missing dist/, and core files use the `@/` alias.
export function coreSourceLoaderPlugins(): unknown[] {
  return [coreSelfResolver(join(CORE_SRC_DIR, '..')), coreAtAlias()];
}

export async function importWithVite(root: string, file: string, vitePlugins: unknown[] = []): Promise<any> {
  const { runnerImport } = await loadVite(root);
  const { module } = await runnerImport(file, { root, configFile: false, logLevel: 'error', plugins: vitePlugins });
  return module;
}

export async function loadPlugins(root: string, pluginsModule: string, vitePlugins: unknown[] = []): Promise<AutonnelPlugin[]> {
  const file = isAbsolute(pluginsModule) ? pluginsModule : resolve(root, pluginsModule);
  if (!existsSync(file)) throw new Error(`plugins module not found: ${file}`);
  const module = await importWithVite(root, file, vitePlugins);
  const plugins = typeof module.createPlugins === 'function' ? module.createPlugins() : module.plugins;
  if (!Array.isArray(plugins)) throw new Error(`${pluginsModule} must export createPlugins() or a plugins array`);
  return plugins;
}
