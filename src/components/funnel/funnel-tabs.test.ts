import { beforeEach, describe, expect, it } from 'vitest';
import { registerPlugins } from '@/integration/register-plugins';
import { getFunnelTabsAppend } from '@/lib/plugins/registry';
import { buildFunnelTabs } from './funnel-tabs';

const tab = { id: 'cloaking', label: 'Cloaking', href: '/funnel/[funnelId]/cloaking', feature: 'cloaking' };

describe('buildFunnelTabs', () => {
  it('puts plugin tabs after Experiment and fills in the funnel id', () => {
    const tabs = buildFunnelTabs('f1', [tab], new Set(['cloaking']));
    expect(tabs.map((t) => t.id)).toEqual(['overview', 'pages', 'analytics', 'marketing', 'experiment', 'cloaking', 'custom-code', 'settings']);
    expect(tabs.find((t) => t.id === 'cloaking')!.href).toBe('/funnel/f1/cloaking');
    expect(tabs[0].href).toBe('/funnel/f1');
  });

  it('hides a plugin tab from viewers without its feature', () => {
    expect(buildFunnelTabs('f1', [tab], new Set()).some((t) => t.id === 'cloaking')).toBe(false);
  });
});

describe('funnel.tabs.append', () => {
  beforeEach(() => registerPlugins([], { checkEngines: false }));

  it('collects tabs and drops them on the next registration', () => {
    registerPlugins([{ name: 'p', version: '0.0.0', uiSlots: { 'funnel.tabs.append': [tab] } }], { checkEngines: false });
    expect(getFunnelTabsAppend()).toEqual([tab]);
    registerPlugins([], { checkEngines: false });
    expect(getFunnelTabsAppend()).toEqual([]);
  });

  it('rejects an id used by a core tab', () => {
    const plugin = { name: 'p', version: '0.0.0', uiSlots: { 'funnel.tabs.append': [{ ...tab, id: 'settings' }] } };
    expect(() => registerPlugins([plugin], { checkEngines: false })).toThrow(/collides with a core funnel tab/);
  });
});
