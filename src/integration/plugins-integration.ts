import type { AstroIntegration } from 'astro';
import type { AutonnelPlugin } from '@/lib/plugins/types';
import { existsSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { builderExtVitePlugin } from './builder-ext-virtual';
import { RUNTIME_PLUGINS_MODULE_ID, runtimePluginsVitePlugin, type BuiltinAssets } from './runtime-plugins-virtual';
import { CORE_SRC_DIR, coreAtAlias, tailwindPluginSources } from './cloudflare-base';
import { coreSelfResolver } from './core-self-resolver';
import { coreSourceLoaderPlugins, importWithVite, loadPlugins } from './load-plugins-module';

export interface AutonnelPluginsOptions {
  plugins?: AutonnelPlugin[];
  pluginsModule?: string | URL;
  builtinAssets?: BuiltinAssets;
  // Source checkout: resolve `autonnel/*` to ./src and compile the plugin packages from source.
  coreFromSource?: boolean;
  pluginPackageDirs?: string[];
  pluginPackageNames?: string[];
}

interface SetupParams {
  addMiddleware: (m: { order: 'pre' | 'post'; entrypoint: string }) => void;
  updateConfig: (config: Record<string, unknown>) => unknown;
  injectRoute: (route: { pattern: string; entrypoint: string }) => void;
  config: { root?: URL };
  logger?: { warn?: (msg: string) => void };
}

type RegisterPlugins = (plugins: AutonnelPlugin[]) => void;

function rootDir(root: URL | undefined): string {
  return root ? fileURLToPath(root) : process.cwd();
}

function resolvePluginsModule(pluginsModule: string | URL | undefined, root: URL | undefined): string | undefined {
  if (!pluginsModule) return undefined;
  const file =
    pluginsModule instanceof URL || pluginsModule.startsWith('file:')
      ? fileURLToPath(pluginsModule)
      : isAbsolute(pluginsModule)
        ? pluginsModule
        : resolve(rootDir(root), pluginsModule);
  if (!existsSync(file)) throw new Error(`autonnel: pluginsModule not found: ${file}`);
  return file;
}

function applyPlugins(
  params: SetupParams,
  opts: AutonnelPluginsOptions,
  plugins: AutonnelPlugin[],
  pluginsModule: string | undefined,
  register: RegisterPlugins,
): void {
  register(plugins);
  const vitePlugins: unknown[] = [
    builderExtVitePlugin(plugins),
    runtimePluginsVitePlugin(join(CORE_SRC_DIR, 'integration/register-plugins.ts'), pluginsModule, opts.builtinAssets),
  ];
  const vite: Record<string, unknown> = { plugins: vitePlugins };
  if (opts.coreFromSource) {
    vitePlugins.unshift(coreSelfResolver(join(CORE_SRC_DIR, '..')));
    vitePlugins.push(tailwindPluginSources([...(opts.pluginPackageDirs ?? []), ...plugins.flatMap((p) => p.tailwindSources ?? [])]));
    // Plugin packages ship TS source; externalized, the server would try to load .ts at runtime.
    if (opts.pluginPackageNames?.length) vite.ssr = { noExternal: [...opts.pluginPackageNames] };
  }
  params.updateConfig({ vite });

  // Plugin routes bypass excludeRoutes: a consumer excludes a core route so a plugin can serve that pattern.
  for (const plugin of plugins) {
    for (const route of plugin.routes ?? []) {
      params.injectRoute({ pattern: route.pattern, entrypoint: route.entrypoint });
    }
  }
}

function prepare(params: SetupParams, opts: AutonnelPluginsOptions): string | undefined {
  const pluginsModule = resolvePluginsModule(opts.pluginsModule, params.config.root);
  if (!pluginsModule && (opts.plugins ?? []).length > 0) {
    params.logger?.warn?.('plugins given without pluginsModule: the production server will not register them unless its entry calls registerPlugins itself');
  }
  params.addMiddleware({ order: 'pre', entrypoint: RUNTIME_PLUGINS_MODULE_ID });
  return pluginsModule;
}

// autonnel() stays synchronous and registers exactly the `plugins` it was given, as before the split.
export function setupAutonnelPlugins(params: SetupParams, opts: AutonnelPluginsOptions, register: RegisterPlugins): void {
  applyPlugins(params, opts, opts.plugins ?? [], prepare(params, opts), register);
}

// A source checkout's astro config is loaded without the `@/` alias, so core modules that use it
// (register-plugins and its graph) are loaded through Vite with that alias instead of a static import.
async function loadRegister(root: string, coreFromSource: boolean | undefined): Promise<RegisterPlugins> {
  if (!coreFromSource) return (await import('./register-plugins')).registerPlugins;
  const mod = await importWithVite(root, join(CORE_SRC_DIR, 'integration/register-plugins.ts'), [coreAtAlias()]);
  return mod.registerPlugins;
}

async function setupFromModule(params: SetupParams, opts: AutonnelPluginsOptions): Promise<void> {
  const pluginsModule = prepare(params, opts);
  const root = rootDir(params.config.root);
  let plugins = opts.plugins ?? [];
  if (plugins.length === 0 && pluginsModule) {
    const loaderPlugins = opts.coreFromSource ? coreSourceLoaderPlugins() : [];
    plugins = await loadPlugins(root, pluginsModule, loaderPlugins);
  }
  applyPlugins(params, opts, plugins, pluginsModule, await loadRegister(root, opts.coreFromSource));
}

export default function autonnelPlugins(opts: AutonnelPluginsOptions = {}): AstroIntegration {
  return {
    name: 'autonnel:plugins',
    hooks: {
      'astro:config:setup': async (params: any) => {
        await setupFromModule(params, opts);
      },
    },
  };
}
