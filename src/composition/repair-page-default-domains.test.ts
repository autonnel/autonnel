import { describe, it, expect, vi, beforeEach } from 'vitest';

const { calls, repairDefaults, invalidateTenantStorefrontCaches } = vi.hoisted(() => {
  const calls: string[] = [];
  return {
    calls,
    repairDefaults: vi.fn(async () => {
      calls.push('repair');
      return 3;
    }),
    invalidateTenantStorefrontCaches: vi.fn(async (tenantId: string) => {
      calls.push(`invalidate:${tenantId}`);
    }),
  };
});

const seenTenants: Array<string | undefined> = [];
vi.mock('@/composition/make-page-domain-backfill', async () => {
  const { tryGetTenantId } = await import('@/lib/tenant/context');
  return {
    makePageDefaultBackfillDeps: () => ({
      repairDefaults: () => {
        seenTenants.push(tryGetTenantId());
        return repairDefaults();
      },
    }),
  };
});
vi.mock('@/lib/adapters/cache/page-host-keys', () => ({ invalidateTenantStorefrontCaches }));

import { runWithTenant } from '@/lib/tenant/context';
import { repairPageDefaultDomains } from './repair-page-default-domains';

describe('repairPageDefaultDomains', () => {
  beforeEach(() => {
    calls.length = 0;
    seenTenants.length = 0;
    vi.clearAllMocks();
  });

  it('repairs inside the tenant context then drops storefront caches', async () => {
    expect(await repairPageDefaultDomains('t1')).toBe(3);
    expect(seenTenants).toEqual(['t1']);
    expect(calls).toEqual(['repair', 'invalidate:t1']);
  });

  it('switches to the requested tenant when called under another one', async () => {
    await runWithTenant('t2', () => repairPageDefaultDomains('t1'));
    expect(seenTenants).toEqual(['t1']);
  });

  it('still drops caches when the repair fails', async () => {
    repairDefaults.mockRejectedValueOnce(new Error('db down'));
    await expect(repairPageDefaultDomains('t1')).rejects.toThrow('db down');
    expect(invalidateTenantStorefrontCaches).toHaveBeenCalledWith('t1');
  });
});
