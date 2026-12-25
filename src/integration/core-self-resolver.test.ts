import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { coreSelfResolver, mapCoreSpecifier } from './core-self-resolver';

const root = resolve(__dirname, '../..');
const exportsMap = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).exports;

describe('mapCoreSpecifier', () => {
  it('maps dist pattern exports to the matching source file', () => {
    expect(mapCoreSpecifier('autonnel/lib/plugins/types', exportsMap, root)).toBe(join(root, 'src/lib/plugins/types.ts'));
  });

  it('maps an exact dist export to source', () => {
    expect(mapCoreSpecifier('autonnel/api', exportsMap, root)).toBe(join(root, 'src/lib/api/guard.ts'));
  });

  it('maps src string targets directly', () => {
    expect(mapCoreSpecifier('autonnel/layouts/DashboardLayout.astro', exportsMap, root)).toBe(join(root, 'src/layouts/DashboardLayout.astro'));
    expect(mapCoreSpecifier('autonnel/plugins', exportsMap, root)).toBe(join(root, 'src/integration/register-plugins.ts'));
  });

  it('returns null for a specifier outside the export map', () => {
    expect(mapCoreSpecifier('autonnel/nope/x', exportsMap, root)).toBeNull();
  });

  it('throws when a dist target has no source counterpart', () => {
    expect(() => mapCoreSpecifier('autonnel/x', { './x': { import: './dist/missing.js' } }, root)).toThrow(/autonnel\/x/);
  });
});

describe('coreSelfResolver', () => {
  it('runs pre and only handles autonnel specifiers', async () => {
    const plugin = coreSelfResolver(root) as any;
    expect(plugin.name).toBe('autonnel:core-self-resolver');
    expect(plugin.enforce).toBe('pre');
    const ctx = { resolve: async (id: string) => ({ id }) };
    expect(await plugin.resolveId.call(ctx, 'react', undefined, {})).toBeNull();
    expect(await plugin.resolveId.call(ctx, 'autonnel-other/x', undefined, {})).toBeNull();
    expect(await plugin.resolveId.call(ctx, 'autonnel/api', undefined, {})).toEqual({ id: join(root, 'src/lib/api/guard.ts') });
  });
});
