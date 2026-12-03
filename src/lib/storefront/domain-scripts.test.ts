import { describe, it, expect, vi } from 'vitest';

const rows = [
  { id: 'legacy', content: 'LEGACY', position: 'HEAD', order: 0, domainId: null },
  { id: 'a', content: 'BRAND_A', position: 'HEAD', order: 1, domainId: 'dom-a' },
  { id: 'b', content: 'BRAND_B', position: 'BODY_END', order: 2, domainId: 'dom-b' },
];

vi.mock('@/lib/tenant/context', () => ({ getCurrentTenantId: () => 'default' }));
vi.mock('@/lib/adapters/cache', () => ({
  getGlobalScriptsFromCache: async () => rows,
  setGlobalScriptsInCache: async () => {},
  getFunnelContextFromCache: async () => null,
  setFunnelContextInCache: async () => {},
}));
vi.mock('@/lib/branding/domain-identity', () => ({
  findTenantDomain: async (host?: string | null) => ({ 'a.test': { id: 'dom-a' }, 'b.test': { id: 'dom-b' } } as Record<string, { id: string }>)[host ?? ''] ?? null,
}));

import { getGlobalScripts } from './storefront-data.loaders';

const contents = async (host: string | null) => {
  const s = await getGlobalScripts(host);
  return [...s.headScripts, ...s.bodyStartScripts, ...s.bodyEndScripts].map((x) => x.content);
};

describe('getGlobalScripts per domain', () => {
  it('serves only the visited domain\'s custom code', async () => {
    expect(await contents('a.test')).toEqual(['BRAND_A']);
    expect(await contents('b.test')).toEqual(['BRAND_B']);
  });

  it('serves nothing on a host that is not bound, and never a pre-domain script', async () => {
    expect(await contents('other.test')).toEqual([]);
  });
});
