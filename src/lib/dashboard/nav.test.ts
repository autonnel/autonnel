import { describe, it, expect } from 'vitest';
import { FEATURES, toGrantKey, type FeatureId } from '@/lib/rbac/config';
import { FEATURES as CATALOG_KEYS } from '@/modules/identity/infra/feature-catalog';
import { WORKSPACE_NAV, SETTINGS_NAV, navVisibility, firstAccessibleHref, type NavGroup, type NavChild } from './nav';

const ALL_ITEMS: Array<NavGroup | NavChild> = [...WORKSPACE_NAV, SETTINGS_NAV].flatMap(
  (g): Array<NavGroup | NavChild> => g.children ?? [g],
);

describe('dashboard nav permissions', () => {
  it('every menu item is gated by at least one feature known to both catalogs', () => {
    const known = new Set<string>(Object.values(FEATURES));
    const catalog = new Set<string>(CATALOG_KEYS);
    for (const item of ALL_ITEMS) {
      expect(item.features?.length, item.id).toBeGreaterThan(0);
      for (const f of item.features ?? []) {
        expect(known.has(f), `${item.id}: ${f}`).toBe(true);
        expect(catalog.has(toGrantKey(f)), `${item.id}: ${toGrantKey(f)}`).toBe(true);
      }
    }
  });

  it('shows only the items the granted features cover', () => {
    const v = navVisibility(new Set<FeatureId>([FEATURES.TRANSACTIONS, FEATURES.SETTINGS_LLM]));
    expect(v['payment.transactions']).toBe(true);
    expect(v['payment.payment']).toBe(false);
    expect(v.payment).toBe(true);
    expect(v['settings.llm']).toBe(true);
    expect(v['settings.storage']).toBe(false);
    expect(v.overview).toBe(false);
  });

  it('shows Audit log only with SETTINGS_AUDIT', () => {
    expect(navVisibility(new Set<FeatureId>([FEATURES.SETTINGS_AUDIT]))['settings.audit-log']).toBe(true);
    expect(navVisibility(new Set<FeatureId>([FEATURES.SETTINGS_LOGS]))['settings.audit-log']).toBe(false);
  });

  it('shows Watches only with AGENT_WATCHES', () => {
    expect(navVisibility(new Set<FeatureId>([FEATURES.AGENT_WATCHES]))['analytics.watches']).toBe(true);
    expect(navVisibility(new Set<FeatureId>([FEATURES.ANALYTICS]))['analytics.watches']).toBe(false);
  });

  it('the settings umbrella feature alone opens no core settings page', () => {
    const v = navVisibility(new Set<FeatureId>([FEATURES.SETTINGS]));
    expect(Object.entries(v).filter(([, on]) => on)).toEqual([]);
  });

  it('lands on the first accessible item, or null when nothing is granted', () => {
    expect(firstAccessibleHref(new Set([FEATURES.OVERVIEW, FEATURES.ORDERS]))).toBe('/overview');
    expect(firstAccessibleHref(new Set([FEATURES.ORDERS_EMAILS]))).toBe('/orders/emails');
    expect(firstAccessibleHref(new Set([FEATURES.SETTINGS_COUPON]))).toBe('/settings/coupons');
    expect(firstAccessibleHref(new Set())).toBeNull();
  });

  it('shows Marketplace as a top-level item after Marketing with the MARKETPLACE feature', () => {
    const ids = WORKSPACE_NAV.map((g) => g.id);
    expect(ids.indexOf('marketplace')).toBe(ids.indexOf('marketing') + 1);
    const group = WORKSPACE_NAV.find((g) => g.id === 'marketplace');
    expect(group).toMatchObject({ label: 'Marketplace', href: '/marketplace', features: [FEATURES.MARKETPLACE], ossOnly: true });
    expect(navVisibility(new Set<FeatureId>([FEATURES.MARKETPLACE]), false).marketplace).toBe(true);
    expect(navVisibility(new Set<FeatureId>([FEATURES.OVERVIEW]), false).marketplace).toBe(false);
  });

  it('hides oss-only items in an overlay deployment', () => {
    const granted = new Set<FeatureId>([FEATURES.MARKETPLACE, FEATURES.MARKETING]);
    const v = navVisibility(granted, true);
    expect(v.marketplace).toBe(false);
    expect(v.marketing).toBe(true);
    expect(firstAccessibleHref(new Set([FEATURES.MARKETPLACE]), undefined, true)).toBeNull();
    expect(firstAccessibleHref(new Set([FEATURES.MARKETPLACE]), undefined, false)).toBe('/marketplace');
  });
});
