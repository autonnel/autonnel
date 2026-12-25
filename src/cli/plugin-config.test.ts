import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ossPluginsOptions, prismaSchemaPath, readPluginManifest } from '../../scripts/plugin-config.mjs';

function rootWith(items: unknown[] | null): string {
  const root = mkdtempSync(join(tmpdir(), 'autonnel-plugin-config-'));
  if (items) writeFileSync(join(root, 'autonnel.plugins.json'), JSON.stringify({ items }));
  return root;
}

const cod = {
  slug: 'cod',
  packageName: '@autonnel/plugin-cod',
  version: '1.0.0',
  dir: 'plugin-cod',
  factory: 'default',
  hasSchema: true,
};

describe('plugin-config', () => {
  it('treats a missing manifest as empty', () => {
    expect(readPluginManifest(rootWith(null))).toEqual({ items: [] });
  });

  it('uses the core schema and no plugin packages for an empty manifest', () => {
    const root = rootWith([]);
    expect(prismaSchemaPath(root)).toBe('prisma/schema.prisma');
    const opts = ossPluginsOptions(root);
    expect(opts).toEqual({
      pluginsModule: join(root, 'autonnel.plugins.ts'),
      coreFromSource: true,
      pluginPackageNames: [],
      pluginPackageDirs: [],
    });
  });

  it('uses the composed schema and lists plugin packages when an item has a schema', () => {
    const root = rootWith([cod]);
    expect(prismaSchemaPath(root)).toBe('prisma/composed');
    const opts = ossPluginsOptions(root);
    expect(opts.pluginPackageNames).toEqual(['@autonnel/plugin-cod']);
    expect(opts.pluginPackageDirs).toEqual([join(root, 'packages/plugin-cod')]);
  });

  it('keeps the core schema when no item has a schema', () => {
    expect(prismaSchemaPath(rootWith([{ ...cod, hasSchema: false }]))).toBe('prisma/schema.prisma');
  });
});
