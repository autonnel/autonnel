import { describe, it, expect, vi, beforeEach } from 'vitest';

const state = vi.hoisted(() => ({ global: false, domains: {} as Record<string, { noindex: boolean | null }> }));
vi.mock('@/lib/config/keys', () => ({ getSiteNoindex: async () => state.global }));
vi.mock('@/lib/branding/domain-identity', () => ({ findTenantDomain: async (h?: string | null) => state.domains[h ?? ''] ?? null }));

import { isNoindexHost } from './noindex';

describe('isNoindexHost', () => {
  beforeEach(() => {
    state.global = false;
    state.domains = { 'staging-b.test': { noindex: true }, 'shop-a.test': { noindex: false } };
  });

  it('hides only the domain that opted out', async () => {
    expect(await isNoindexHost('staging-b.test')).toBe(true);
    expect(await isNoindexHost('shop-a.test')).toBe(false);
    expect(await isNoindexHost('unbound.test')).toBe(false);
  });

  it('the site-wide switch hides domains without their own value and unbound hosts', async () => {
    state.global = true;
    state.domains['default.test'] = { noindex: null };
    expect(await isNoindexHost('default.test')).toBe(true);
    expect(await isNoindexHost('unbound.test')).toBe(true);
    expect(await isNoindexHost(null)).toBe(true);
  });

  it("a domain's own value wins over the site-wide switch", async () => {
    state.global = true;
    expect(await isNoindexHost('shop-a.test')).toBe(false);
    expect(await isNoindexHost('staging-b.test')).toBe(true);
    state.global = false;
    expect(await isNoindexHost('staging-b.test')).toBe(true);
  });
});
