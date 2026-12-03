import { describe, it, expect, beforeEach } from 'vitest';
import { registerPlugins } from '@/integration/register-plugins';
import { getAnalyticsTabsAppend } from '@/lib/plugins/registry';
import { WORKSPACE_NAV, navVisibility } from '@/lib/dashboard/nav';
import { FEATURES } from '@/lib/rbac/config';
import { decorateGroup, type VisibleChild } from './sidebar-nav';

const analytics = WORKSPACE_NAV.find((g) => g.id === 'analytics')!;
const adJourney: VisibleChild = { id: 'analytics.ad-journey', label: 'Ad Journey', href: '/analytics/ad-journey', features: [], visible: true };

describe('analytics submenu', () => {
  beforeEach(() => registerPlugins([], { checkEngines: false }));

  it('collects analytics.tabs.append from plugins', () => {
    const tab = { id: 'ad-journey', label: 'Ad Journey', href: '/analytics/ad-journey', feature: 'adjourney' };
    registerPlugins([{ name: 'p', version: '0.0.0', uiSlots: { 'analytics.tabs.append': [tab] } }], { checkEngines: false });
    expect(getAnalyticsTabsAppend()).toEqual([tab]);
  });

  it('shows Overview, Page data and Interest with analytics, and Currency only with settings.currency', () => {
    const item = decorateGroup(analytics, navVisibility(new Set([FEATURES.ANALYTICS])), new Set(), {});
    expect(item.children!.filter((c) => c.visible).map((c) => c.href)).toEqual(['/analytics', '/analytics/pages', '/analytics/interest']);
    expect(item.visible).toBe(true);
  });

  it('inserts plugin items before Currency', () => {
    const v = navVisibility(new Set([FEATURES.ANALYTICS, FEATURES.SETTINGS_CURRENCY]));
    const item = decorateGroup(analytics, v, new Set(), { analytics: [adJourney] });
    expect(item.children!.map((c) => c.id)).toEqual(['analytics.overview', 'analytics.pages', 'analytics.interest', 'analytics.watches', 'analytics.ad-journey', 'analytics.currency']);
  });

  it('hides the group when no child is visible', () => {
    const item = decorateGroup(analytics, navVisibility(new Set()), new Set(), { analytics: [{ ...adJourney, visible: false }] });
    expect(item.visible).toBe(false);
  });

  it('does not leak one group\'s plugin items into another', () => {
    const orders = WORKSPACE_NAV.find((g) => g.id === 'orders')!;
    const item = decorateGroup(orders, navVisibility(new Set([FEATURES.ORDERS])), new Set(), { analytics: [adJourney] });
    expect(item.children!.map((c) => c.id)).not.toContain('analytics.ad-journey');
  });
});
