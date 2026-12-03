import { describe, it, expect, vi, beforeEach } from 'vitest';

const { calls, write } = vi.hoisted(() => ({ calls: [] as string[], write: vi.fn() }));

vi.mock('@/lib/db', () => ({
  getBasePrisma: () => ({
    page: { findMany: async () => [{ tenantId: 't1' }] },
    domain: { findMany: async () => [{ tenantId: 't1' }, { tenantId: 't2' }] },
  }),
}));
vi.mock('@/lib/tenant/context', () => ({ runWithTenant: (_t: string, fn: () => unknown) => fn() }));
vi.mock('@/composition/make-page-domain-backfill', () => ({
  makePageDomainBackfillDeps: (t: string) => t,
  migrateLegacyBrandLogo: async () => false,
  migrateMergedDomainGrants: async () => 0,
  backfillOrderStorefrontHosts: async () => 0,
  migrateDomainNoindexToInherit: async () => 0,
  makePageDefaultBackfillDeps: (t: string) => ({
    tenantId: t,
    repairDefaults: async () => {
      calls.push(`repair:${t}`);
      return 1;
    },
  }),
  makeScriptDomainBackfillDeps: (t: string) => t,
}));
vi.mock('@/modules/authoring/application/backfill-page-domains', () => ({
  backfillPageDomains: async (t: string) => {
    calls.push(`domains:${t}`);
    return { inserted: 0, skipped: 'marker' };
  },
  backfillPageDefaultDomains: async ({ tenantId }: { tenantId: string }) => {
    calls.push(`defaults:${tenantId}`);
    return tenantId === 't2' ? { updated: 0, skipped: 'marker' } : { updated: 2, skipped: null };
  },
}));
vi.mock('@/modules/site-config/application/backfill-script-domains', () => ({
  backfillScriptDomains: async () => ({ copied: 0 }),
}));

import { runPagesBackfillDomains } from './pages-backfill-domains';

describe('runPagesBackfillDomains', () => {
  beforeEach(() => {
    calls.length = 0;
    vi.spyOn(process.stdout, 'write').mockImplementation(write);
  });

  it('runs the default backfill for every tenant after the domain backfill, even when its marker is set', async () => {
    await runPagesBackfillDomains([]);
    expect(calls).toEqual(['domains:t1', 'defaults:t1', 'domains:t2', 'defaults:t2', 'repair:t2']);
    expect(write).toHaveBeenCalledWith('tenant t1: pages skipped (marker), defaults set 2, custom code copies 0, roles moved to the Domains permission 0, orders given their checkout domain 0, domains set to follow the site-wide noindex 0\n');
  });

  it('reruns the idempotent repair when the default marker is already set', async () => {
    await runPagesBackfillDomains([]);
    expect(calls.filter((c) => c.startsWith('repair'))).toEqual(['repair:t2']);
    expect(write).toHaveBeenCalledWith('tenant t2: pages skipped (marker), defaults set 1, custom code copies 0, roles moved to the Domains permission 0, orders given their checkout domain 0, domains set to follow the site-wide noindex 0\n');
  });
});
