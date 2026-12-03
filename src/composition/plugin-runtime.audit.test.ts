import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { AuditEntryInput } from '@/lib/audit/types';

const h = vi.hoisted(() => ({ entries: [] as AuditEntryInput[] }));
vi.mock('@/lib/audit/record', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audit/record')>()),
  recordAudit: (entry: AuditEntryInput) => h.entries.push(entry),
}));

import { makePluginRuntime } from './plugin-runtime';
import { registerPlugins } from '@/integration/register-plugins';
import { listPluginAuditActions, resetUiAndPolicyRegistry } from '@/lib/plugins/registry';
import type { AutonnelPlugin } from '@/lib/plugins/types';

const plugin = (auditActions: AutonnelPlugin['auditActions'], features?: AutonnelPlugin['features']): AutonnelPlugin => ({
  name: 'plugin-cloaking',
  version: '1.0.0',
  features,
  auditActions,
});

beforeEach(() => {
  h.entries.length = 0;
});
afterEach(() => resetUiAndPolicyRegistry());

describe('plugin audit actions', () => {
  it('records a declared action as plugin.<name>.<event>', () => {
    registerPlugins([plugin({ 'rule_set.changed': { feature: 'cloaking.edit', label: 'Cloaking rule set changed' } }, [{ id: 'cloaking.edit', label: 'Cloaking: edit', description: 'Edit cloaking' }])], { checkEngines: false });
    makePluginRuntime('plugin-cloaking').recordAudit({
      event: 'rule_set.changed',
      entityType: 'cloaking_rule_set',
      entityId: 'rs1',
      entityLabel: 'Bots',
      summary: 'Changed rule set Bots',
      changes: [{ field: 'rules', before: 2, after: 3 }],
    });
    expect(h.entries).toEqual([{
      action: 'plugin.plugin-cloaking.rule_set.changed',
      entityType: 'cloaking_rule_set',
      entityId: 'rs1',
      entityLabel: 'Bots',
      summary: 'Changed rule set Bots',
      changes: [{ field: 'rules', before: 2, after: 3 }],
    }]);
    expect(listPluginAuditActions()).toEqual([
      { action: 'plugin.plugin-cloaking.rule_set.changed', pluginName: 'plugin-cloaking', event: 'rule_set.changed', feature: 'cloaking.edit', label: 'Cloaking rule set changed' },
    ]);
  });

  it('rejects an undeclared action and records nothing', () => {
    registerPlugins([plugin({ changed: { feature: 'SETTINGS', label: 'Changed' } })], { checkEngines: false });
    expect(() =>
      makePluginRuntime('plugin-cloaking').recordAudit({ event: 'deleted', entityType: 'x', summary: 'Deleted' }),
    ).toThrow(/did not declare audit action deleted/);
    expect(() =>
      makePluginRuntime('other-plugin').recordAudit({ event: 'changed', entityType: 'x', summary: 'Changed' }),
    ).toThrow(/did not declare/);
    expect(h.entries).toEqual([]);
  });

  it('rejects malformed declarations at registration', () => {
    expect(() => registerPlugins([plugin({ 'Bad Event': { feature: 'SETTINGS', label: 'x' } })], { checkEngines: false })).toThrow(/audit action/);
    expect(() => registerPlugins([plugin({ changed: { feature: 'not.a.feature', label: 'x' } })], { checkEngines: false })).toThrow(/feature/);
    expect(() => registerPlugins([plugin({ changed: { feature: 'SETTINGS', label: '' } })], { checkEngines: false })).toThrow(/label/);
  });
});
