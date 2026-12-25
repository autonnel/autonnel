import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import autonnel from './index';
import autonnelPlugins from './plugins-integration';
import { RUNTIME_PLUGINS_MODULE_ID } from './runtime-plugins-virtual';
import {
  getPluginCrons,
  getPluginSettingsPanels,
  getPolicyHooks,
  getPublicPluginPaths,
  getPublicPluginPrefixes,
  getUiSlotList,
  resetUiAndPolicyRegistry,
} from '@/lib/plugins/registry';
import type { AutonnelPlugin } from '@/lib/plugins/types';

const fakePluginWithRoute: AutonnelPlugin = {
  name: 'fake',
  version: '1.0.0',
  routes: [{ pattern: '/fake/[id]', entrypoint: '/x/fake.astro' }],
};

function stubs(root?: URL) {
  return {
    addMiddleware: vi.fn(),
    updateConfig: vi.fn(),
    injectRoute: vi.fn(),
    logger: { warn: vi.fn(), info: vi.fn() },
    config: root ? { root } : {},
    command: 'build',
  };
}

const vitePluginNames = (updateConfig: ReturnType<typeof vi.fn>) =>
  updateConfig.mock.calls.flatMap((c) => (c[0].vite?.plugins ?? []).map((p: any) => p.name));

describe('autonnelPlugins()', () => {
  afterEach(() => resetUiAndPolicyRegistry());

  it('adds the runtime middleware, plugin routes and virtual modules', async () => {
    const s = stubs();
    await autonnelPlugins({ plugins: [fakePluginWithRoute] }).hooks['astro:config:setup']!(s as any);
    expect(s.addMiddleware.mock.calls).toEqual([[{ order: 'pre', entrypoint: RUNTIME_PLUGINS_MODULE_ID }]]);
    expect(s.injectRoute).toHaveBeenCalledWith({ pattern: '/fake/[id]', entrypoint: '/x/fake.astro' });
    const names = vitePluginNames(s.updateConfig);
    expect(names).toContain('autonnel:builder-ext');
    expect(names).toContain('autonnel:runtime-plugins');
    expect(names).not.toContain('autonnel:core-self-resolver');
  });

  it('adds the source resolver, tailwind sources and noExternal in core-from-source mode', async () => {
    const s = stubs();
    await autonnelPlugins({
      plugins: [fakePluginWithRoute],
      coreFromSource: true,
      pluginPackageNames: ['@autonnel/plugin-cod'],
      pluginPackageDirs: ['/x/packages/plugin-cod'],
    }).hooks['astro:config:setup']!(s as any);
    const names = vitePluginNames(s.updateConfig);
    expect(names).toEqual(expect.arrayContaining(['autonnel:core-self-resolver', 'autonnel:tailwind-plugin-sources']));
    const noExternal = s.updateConfig.mock.calls.flatMap((c) => c[0].vite?.ssr?.noExternal ?? []);
    expect(noExternal).toContain('@autonnel/plugin-cod');
  });

  it('loads build-time plugins from pluginsModule when no list is given', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'autonnel-plugins-int-'));
    writeFileSync(
      join(dir, 'plugins.ts'),
      "export function createPlugins() { return [{ name: 'm', version: '1.0.0', routes: [{ pattern: '/mod/[id]', entrypoint: '/x/mod.astro' }] }]; }\n",
    );
    const s = stubs(pathToFileURL(dir + '/'));
    await autonnelPlugins({ pluginsModule: 'plugins.ts' }).hooks['astro:config:setup']!(s as any);
    expect(s.injectRoute).toHaveBeenCalledWith({ pattern: '/mod/[id]', entrypoint: '/x/mod.astro' });
    expect(s.addMiddleware.mock.calls[0][0]).toEqual({ order: 'pre', entrypoint: RUNTIME_PLUGINS_MODULE_ID });
  });

  it('resolves autonnel/* imports of the plugins module to core source in core-from-source mode', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'autonnel-plugins-src-'));
    writeFileSync(
      join(dir, 'plugins.ts'),
      "import { satisfiesRange } from 'autonnel/lib/plugins/semver-range';\n" +
        "export function createPlugins() { return satisfiesRange('1.2.0', '^1.0.0') ? [{ name: 'src', version: '1.0.0', routes: [{ pattern: '/src/[id]', entrypoint: '/x/src.astro' }] }] : []; }\n",
    );
    const s = stubs(pathToFileURL(dir + '/'));
    await autonnelPlugins({ pluginsModule: 'plugins.ts', coreFromSource: true }).hooks['astro:config:setup']!(s as any);
    expect(s.injectRoute).toHaveBeenCalledWith({ pattern: '/src/[id]', entrypoint: '/x/src.astro' });
  });

  it('still validates plugins at build time in core-from-source mode', async () => {
    const bad: AutonnelPlugin = { name: 'bad', version: '1.0.0', crons: [{ name: 'nope', intervalMs: 60_000, run: async () => {} }] as any };
    await expect(autonnelPlugins({ plugins: [bad], coreFromSource: true }).hooks['astro:config:setup']!(stubs() as any)).rejects.toThrow(/cron name/);
  });

  it('sets ssr.noExternal only when plugin packages are given', async () => {
    const s = stubs();
    await autonnelPlugins({ plugins: [fakePluginWithRoute], coreFromSource: true, pluginPackageNames: [] }).hooks['astro:config:setup']!(s as any);
    expect(s.updateConfig.mock.calls.some((c) => c[0].vite?.ssr)).toBe(false);
  });

  it('resolves a relative pluginsModule against the cwd when the config has no root', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'autonnel-plugins-cwd-'));
    writeFileSync(join(dir, 'plugins.ts'), 'export function createPlugins() { return []; }\n');
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue(dir);
    try {
      const s = stubs();
      await autonnelPlugins({ pluginsModule: 'plugins.ts' }).hooks['astro:config:setup']!(s as any);
      expect(s.addMiddleware).toHaveBeenCalled();
    } finally {
      cwd.mockRestore();
    }
  });
});

describe('registry equivalence with autonnel()', () => {
  afterEach(() => resetUiAndPolicyRegistry());

  const p1: AutonnelPlugin = {
    name: 'p1',
    version: '1.0.0',
    routes: [{ pattern: '/go/p1/[id]', entrypoint: '/x/p1.astro', public: true }],
    settingsPanels: [{ id: 'p1-panel', title: 'P1', configKey: 'p1.config', fields: [] }],
    crons: [{ name: 'plugin.p1.tick', intervalMs: 300_000, run: async () => {} }],
  };
  const p2: AutonnelPlugin = {
    name: 'p2',
    version: '1.0.0',
    routes: [{ pattern: '/p2/admin', entrypoint: '/x/p2.astro' }],
    uiSlots: { 'settings.menu.append': [{ id: 'p2.menu', label: 'P2', href: '/p2/admin' }] },
  };

  const snapshot = () => ({
    panels: getPluginSettingsPanels().map((p) => p.id),
    crons: getPluginCrons().map((c) => c.cron.name),
    menu: getUiSlotList('settings.menu.append'),
    prefixes: getPublicPluginPrefixes(),
    paths: getPublicPluginPaths(),
    hooks: Object.keys(getPolicyHooks()).sort(),
  });

  it('registers the same plugin state and plugin routes', async () => {
    const a = stubs();
    await autonnel({ plugins: [p1, p2] }).hooks['astro:config:setup']!(a as any);
    const viaAutonnel = snapshot();
    const autonnelPluginRoutes = a.injectRoute.mock.calls.map((c) => c[0]).filter((r) => r.entrypoint.startsWith('/x/'));
    resetUiAndPolicyRegistry();

    const b = stubs();
    await autonnelPlugins({ plugins: [p1, p2] }).hooks['astro:config:setup']!(b as any);
    expect(snapshot()).toEqual(viaAutonnel);
    expect(viaAutonnel.panels).toEqual(['p1-panel']);
    expect(b.injectRoute.mock.calls.map((c) => c[0])).toEqual(autonnelPluginRoutes);
  });
});
