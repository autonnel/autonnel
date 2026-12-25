import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import { registerPlugins, RESERVED_TOP_LEVEL_SEGMENTS } from './register-plugins';
import { isPublicStorefrontPath } from '@/lib/runtime/admin-host';
import { z } from 'zod';
import { getPluginAgentTools, getPluginTaggables, getPublicPluginPrefixes, resetUiAndPolicyRegistry } from '@/lib/plugins/registry';
import type { PluginRoute } from '@/lib/plugins/types';

const pub = (pattern: string): PluginRoute => ({ pattern, entrypoint: 'a.astro', public: true });
const register = (routes: PluginRoute[]) => registerPlugins([{ name: 'p', version: '1.0.0', routes }], { checkEngines: false });

describe('public plugin routes', () => {
  afterEach(() => resetUiAndPolicyRegistry());

  it("collects '/go/aff/' from '/go/aff/[id]' and ignores non-public routes", () => {
    register([
      { pattern: '/go/aff/[id]', entrypoint: 'a.astro', public: true },
      { pattern: '/private/[id]', entrypoint: 'b.astro' },
    ]);
    expect(getPublicPluginPrefixes()).toEqual(['/go/aff/']);
  });

  it('rejects a public route without a static prefix or under /api/', () => {
    expect(() => register([{ pattern: '/[slug]', entrypoint: 'a.astro', public: true }])).toThrow(/static prefix/);
    expect(() => register([{ pattern: '/', entrypoint: 'a.astro', public: true }])).toThrow(/static prefix/);
    expect(() => register([{ pattern: '/api/x/[id]', entrypoint: 'a.astro', public: true }])).toThrow(/\/api\//);
  });

  it('rejects reserved segments and prefixes that do not end at a slash', () => {
    expect(() => register([pub('/settings/[id]')])).toThrow(/reserved/);
    expect(() => register([pub('/login')])).toThrow(/reserved/);
    expect(() => register([pub('/s[x]')])).toThrow(/ending with/);
    expect(() => register([pub('/go[id]')])).toThrow(/ending with/);
  });

  it('matches a static public path exactly and a dynamic one only under its prefix', () => {
    register([pub('/go/ping'), pub('/go/aff/[id]')]);
    expect(isPublicStorefrontPath('/go/ping')).toBe(true);
    expect(isPublicStorefrontPath('/go/ping/x')).toBe(true);
    expect(isPublicStorefrontPath('/go/pingx')).toBe(false);
    expect(isPublicStorefrontPath('/go/aff/abc')).toBe(true);
    expect(isPublicStorefrontPath('/go/affx')).toBe(false);
    expect(isPublicStorefrontPath('/go/aff')).toBe(false);
  });

  it('rejects a public route overlapping another plugin route', () => {
    expect(() =>
      registerPlugins(
        [
          { name: 'a', version: '1.0.0', routes: [pub('/go/aff/[id]')] },
          { name: 'b', version: '1.0.0', routes: [{ pattern: '/go/aff/admin/[x]', entrypoint: 'b.astro' }] },
        ],
        { checkEngines: false },
      ),
    ).toThrow(/overlaps/);
  });

  it('rejects the reverse overlap and leaves the registry untouched', () => {
    register([pub('/keep/[id]')]);
    expect(() =>
      registerPlugins(
        [
          { name: 'a', version: '1.0.0', routes: [{ pattern: '/go/aff/[id]', entrypoint: 'a.astro' }] },
          { name: 'b', version: '1.0.0', routes: [pub('/go/aff/x/[id]')] },
        ],
        { checkEngines: false },
      ),
    ).toThrow(/overlaps/);
    expect(getPublicPluginPrefixes()).toEqual(['/keep/']);
  });

  it('normalizes trailing slashes and ignores case of reserved segments', () => {
    register([pub('/go/ping/')]);
    expect(isPublicStorefrontPath('/go/ping')).toBe(true);
    expect(isPublicStorefrontPath('/go/pingx')).toBe(false);
    expect(() => register([pub('/Settings/[id]')])).toThrow(/reserved/);
  });

  it('reserves every top-level entry of src/pages', () => {
    const dir = join(process.cwd(), 'src/pages');
    const names = readdirSync(dir).map((n) => n.replace(/\.[^.]+$/, '')).filter((n) => n !== 'index');
    const missing = names.filter((n) => !RESERVED_TOP_LEVEL_SEGMENTS.includes(n));
    expect(missing).toEqual([]);
  });
});

describe('plugin agent tools', () => {
  afterEach(() => resetUiAndPolicyRegistry());
  const tool = (name: string) => ({
    name,
    title: 't',
    description: 'd',
    requiredFeature: 'ORDERS',
    inputSchema: z.object({}),
    handler: async () => ({}),
  });
  const regTool = (plugin: string, t: ReturnType<typeof tool>, features?: { id: string; label: string; description: string }[]) =>
    registerPlugins([{ name: plugin, version: '1.0.0', features, agentTools: [t] }], { checkEngines: false });
  const reg = (name: string) => registerPlugins([{ name: 'p', version: '1.0.0', agentTools: [tool(name)] }], { checkEngines: false });

  it('registerPlugins stores agentTools and rejects a name that breaks the pattern', () => {
    reg('report');
    expect(getPluginAgentTools().map((t) => t.tool.name)).toEqual(['report']);
    expect(() => reg('Bad-Name')).toThrow(/agent tool name/);
    expect(() => registerPlugins([{ name: 'p', version: '1.0.0', agentTools: [tool('a'), tool('a')] }], { checkEngines: false })).toThrow(/already registered/);
  });

  it('rejects a requiredFeature that is neither core nor the plugin own', () => {
    expect(() => regTool('p', { ...tool('a'), requiredFeature: 'nope' })).toThrow(/requiredFeature/);
    expect(() => regTool('p', { ...tool('a'), requiredFeature: 'mine' }, [{ id: 'mine', label: 'Mine', description: 'd' }])).not.toThrow();
  });

  it('rejects a full name already registered by another plugin', () => {
    expect(() =>
      registerPlugins(
        [
          { name: '@a/plugin-x', version: '1.0.0', agentTools: [tool('t')] },
          { name: '@b/plugin-x', version: '1.0.0', agentTools: [tool('t')] },
        ],
        { checkEngines: false },
      ),
    ).toThrow(/already registered by/);
  });
});

describe('plugin agent tools offered to API clients', () => {
  afterEach(() => resetUiAndPolicyRegistry());
  const plugin = (rest: { method: string; path: string }) =>
    ({
      name: 'p',
      version: '1.0.0',
      routes: [{ pattern: '/api/v1.1/things/[id]', entrypoint: 'things.ts' }],
      agentTools: [{ name: 'get', title: 't', description: 'd', requiredFeature: 'ORDERS', inputSchema: z.object({}), handler: async () => ({}), rest }],
    }) as never;
  const reg = (rest: { method: string; path: string }) => registerPlugins([plugin(rest)], { checkEngines: false });

  it('accepts a rest address served by one of the plugin routes', () => {
    expect(() => reg({ method: 'GET', path: '/api/v1.1/things/:id' })).not.toThrow();
  });

  it('rejects an unknown method, a path outside /api/v1.1/ and a path without a route', () => {
    expect(() => reg({ method: 'get', path: '/api/v1.1/things/:id' })).toThrow(/rest method/);
    expect(() => reg({ method: 'GET', path: '/api/things/:id' })).toThrow(/must start with \/api\/v1\.1\//);
    expect(() => reg({ method: 'GET', path: '/api/v1.1/other' })).toThrow(/no route/);
  });
});

describe('plugin taggables', () => {
  afterEach(() => resetUiAndPolicyRegistry());
  const plugin = (name: string, type: string, over: object = {}) =>
    ({ name, version: '1.0.0', taggables: [{ type, label: 'Things', plural: 'things', labels: async () => new Map(), ...over }] }) as never;

  it('collects the types with their plugin', () => {
    registerPlugins([plugin('a', 'plugin:thing')], { checkEngines: false });
    expect(getPluginTaggables().map((t) => [t.pluginName, t.taggable.type])).toEqual([['a', 'plugin:thing']]);
  });

  it('rejects a type without the prefix, a blank label and a type registered twice', () => {
    expect(() => registerPlugins([plugin('a', 'thing')], { checkEngines: false })).toThrow(/a.*"thing" must match/s);
    expect(() => registerPlugins([plugin('a', 'plugin:thing', { label: ' ' })], { checkEngines: false })).toThrow(/label/);
    expect(() => registerPlugins([plugin('a', 'plugin:thing'), plugin('b', 'plugin:thing')], { checkEngines: false })).toThrow(/b.*"plugin:thing" is already registered by a/s);
  });
});
