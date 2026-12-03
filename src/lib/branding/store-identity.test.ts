import { describe, it, expect, vi, beforeEach } from 'vitest';

const state = vi.hoisted(() => ({
  domains: {} as Record<string, Record<string, unknown>>,
  primary: null as Record<string, unknown> | null,
  legacyLogo: undefined as { url: string } | undefined,
}));

vi.mock('./domain-identity', () => ({ findTenantDomain: async (host?: string | null) => (host ? state.domains[host] ?? null : null) }));
vi.mock('@/lib/repositories/domain.repository', () => ({ PrismaDomainRepository: class { getPrimary = async () => state.primary; } }));
vi.mock('@/lib/config/keys', () => ({
  getBrandingLogo: async () => state.legacyLogo,
  getDefaultCdnUrl: async () => undefined,
  getSiteTimezone: async () => 'UTC',
}));
vi.mock('@/lib/email/domain-transport', () => ({ resolveEmailTransport: async () => ({ sender: { fromEmail: 'default@shop-a.com' } }) }));

import { resolveBrand, loadStoreIdentity } from './store-identity';

const row = (host: string, over: Record<string, unknown> = {}) => ({
  host, isPrimary: false, storeName: null, logoUrl: null, faviconUrl: null, fromEmail: null, ...over,
});

describe('resolveBrand', () => {
  beforeEach(() => {
    state.primary = row('shop-a.com', { isPrimary: true, storeName: 'Shop A', logoUrl: 'https://cdn/a.png', faviconUrl: 'https://cdn/a.ico' });
    state.domains = { 'shop-a.com': state.primary, 'shop-b.com': row('shop-b.com', { storeName: 'Shop B', faviconUrl: 'https://cdn/b.ico' }) };
    state.legacyLogo = { url: 'https://cdn/legacy.png' };
  });

  it('uses the visited domain and never borrows another domain\'s logo', async () => {
    expect(await resolveBrand('shop-b.com')).toEqual({ host: 'shop-b.com', storeName: 'Shop B', logoUrl: null, faviconUrl: 'https://cdn/b.ico' });
  });

  it('falls back to the primary brand for hosts that are not bound', async () => {
    expect(await resolveBrand('foo.workers.dev')).toEqual({ host: 'shop-a.com', storeName: 'Shop A', logoUrl: 'https://cdn/a.png', faviconUrl: 'https://cdn/a.ico' });
  });

  it('names a domain without a store name after its host', async () => {
    state.domains['shop-c.com'] = row('shop-c.com');
    expect((await resolveBrand('shop-c.com')).storeName).toBe('shop-c.com');
  });

  it('ignores the legacy branding logo once domains exist (the backfill moved it onto the primary)', async () => {
    state.primary = row('shop-a.com', { isPrimary: true });
    state.domains['shop-a.com'] = state.primary;
    expect((await resolveBrand('shop-a.com')).logoUrl).toBeNull();
    expect((await resolveBrand('shop-b.com')).logoUrl).toBeNull();
  });

  it('shows a neutral brand on an unbound storefront host but the primary brand for mail', async () => {
    expect(await resolveBrand('stray.example.com', { unbound: 'neutral' })).toEqual({ host: null, storeName: 'stray.example.com', logoUrl: null, faviconUrl: null });
    expect((await resolveBrand('stray.example.com')).storeName).toBe('Shop A');
    expect((await resolveBrand('shop-b.com', { unbound: 'neutral' })).storeName).toBe('Shop B');
  });

  it('works with no domains bound at all', async () => {
    state.primary = null;
    state.domains = {};
    expect(await resolveBrand(null)).toEqual({ host: null, storeName: '', logoUrl: 'https://cdn/legacy.png', faviconUrl: null });
  });
});

describe('loadStoreIdentity', () => {
  it('builds the email identity of the sale domain', async () => {
    state.primary = row('shop-a.com', { isPrimary: true, storeName: 'Shop A' });
    state.domains = { 'shop-b.com': row('shop-b.com', { storeName: 'Shop B', logoUrl: 'https://cdn/b.png', fromEmail: 'hi@shop-b.com', timeZone: 'Europe/Berlin' }) };
    expect(await loadStoreIdentity('shop-b.com')).toEqual({
      storeName: 'Shop B', storeUrl: 'https://shop-b.com', storeEmail: 'hi@shop-b.com', storeLogo: 'https://cdn/b.png', timeZone: 'Europe/Berlin',
    });
    expect((await loadStoreIdentity('unbound.com')).timeZone).toBe('UTC');
  });
});
