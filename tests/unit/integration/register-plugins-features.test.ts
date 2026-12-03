import { describe, it, expect, afterEach } from 'vitest';
import { registerPlugins } from '@/integration/register-plugins';
import { getPluginFeatures } from '@/modules/shared-kernel/plugin-features';
import { allFeatureIds, featureLabel, featureDescription, fromGrantKey, grantsToFeatureIds, toGrantKey } from '@/lib/rbac/config';
import { StaticFeatureCatalog } from '@/modules/identity/infra/feature-catalog';
import { buildFeatureGroups } from '@/lib/dashboard/permissions-helpers';
import { RolePolicy } from '@/modules/identity/domain/role-policy';
import type { AutonnelPlugin } from '@/lib/plugins/types';

function plugin(name: string, features: AutonnelPlugin['features']): AutonnelPlugin {
  return { name, version: '1.0.0', features };
}

const CLOAKING = plugin('cloak', [
  { id: 'cloaking', label: 'Cloaking', description: 'View cloaking' },
  { id: 'cloaking.edit', label: 'Cloaking: Edit', description: 'Change cloaking' },
]);

afterEach(() => registerPlugins([], { checkEngines: false }));

describe('plugin features', () => {
  it('are registered and resolvable everywhere core features are', () => {
    registerPlugins([CLOAKING], { checkEngines: false });

    expect(getPluginFeatures().map((f) => f.id)).toEqual(['cloaking', 'cloaking.edit']);
    expect(allFeatureIds()).toEqual(expect.arrayContaining(['overview', 'cloaking', 'cloaking.edit']));
    expect(toGrantKey('cloaking.edit')).toBe('CLOAKING_EDIT');
    expect(fromGrantKey('CLOAKING_EDIT')).toBe('cloaking.edit');
    expect(grantsToFeatureIds(['CLOAKING', 'MARKETING', 'UNKNOWN'])).toEqual(['cloaking', 'marketing']);
    expect(featureLabel('cloaking.edit')).toBe('Cloaking: Edit');
    expect(featureDescription('cloaking')).toBe('View cloaking');

    const catalog = new StaticFeatureCatalog().allKeys();
    expect(catalog.has('CLOAKING')).toBe(true);
    expect(catalog.has('CLOAKING_EDIT')).toBe(true);
    expect(catalog.has('ORDERS')).toBe(true);
  });

  it('can be granted to a role and are dropped once the plugin is gone', () => {
    registerPlugins([CLOAKING], { checkEngines: false });
    const role = RolePolicy.create({ id: 'r1', name: 'Ops', description: null, isSystem: false, grants: [] });
    role.setFeatureGrants(['CLOAKING', 'CLOAKING_EDIT', 'ORDERS', 'BOGUS'], new StaticFeatureCatalog().allKeys());
    expect(role.grants().map(String).sort()).toEqual(['CLOAKING', 'CLOAKING_EDIT', 'ORDERS']);

    registerPlugins([], { checkEngines: false });
    expect(grantsToFeatureIds(role.grants().map(String))).toEqual(['orders']);
    expect(new StaticFeatureCatalog().allKeys().has('CLOAKING')).toBe(false);
  });

  it('get their own group in the permissions editor', () => {
    registerPlugins([CLOAKING], { checkEngines: false });
    const group = buildFeatureGroups().find((g) => g.key === 'cloaking');
    expect(group?.label).toBe('Cloaking');
    expect(group?.children.map((c) => [c.id, c.label])).toEqual([
      ['cloaking', 'Cloaking'],
      ['cloaking.edit', 'Cloaking: Edit'],
    ]);
  });

  it.each([
    ['Cloaking', 'must match'],
    ['cloaking_edit', 'must match'],
    ['settings.logs', 'collides with a core feature'],
    ['settings-logs', 'collides with a core feature'],
    ['api-keys', 'collides with a core feature'],
  ])('rejects feature id %s', (id, message) => {
    expect(() => registerPlugins([plugin('bad', [{ id, label: 'X', description: '' }])], { checkEngines: false })).toThrow(message);
  });

  it('rejects a feature id registered by two plugins and a missing label', () => {
    expect(() => registerPlugins([CLOAKING, plugin('other', [{ id: 'cloaking', label: 'X', description: '' }])], { checkEngines: false })).toThrow(
      'already registered by cloak',
    );
    expect(() => registerPlugins([plugin('bad', [{ id: 'reports', label: ' ', description: '' }])], { checkEngines: false })).toThrow('needs a label');
  });
});
