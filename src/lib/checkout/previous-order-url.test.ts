import { beforeEach, describe, expect, it, vi } from 'vitest';

const { prisma, findTenantDomain } = vi.hoisted(() => ({
  prisma: {
    order: { findFirst: vi.fn() },
    funnel: { findFirst: vi.fn() },
    page: { findMany: vi.fn() },
    pageDomain: { findMany: vi.fn() },
  },
  findTenantDomain: vi.fn(),
}));

vi.mock('@/lib/db', () => ({ getBasePrisma: () => prisma }));
vi.mock('@/lib/branding/domain-identity', () => ({ findTenantDomain }));
vi.mock('@/lib/repositories/tenant-helpers', () => ({ withTenantWhere: (w: object) => ({ ...w, tenantId: 't1' }) }));

import { resolvePreviousOrderUrl } from './previous-order-url';

const domains: Record<string, { id: string; host: string }> = {
  'shop.example': { id: 'd1', host: 'shop.example' },
  'other.example': { id: 'd2', host: 'other.example' },
};

beforeEach(() => {
  Object.values(prisma).forEach((m) => Object.values(m).forEach((f) => f.mockReset()));
  findTenantDomain.mockReset();
  findTenantDomain.mockImplementation(async (h: string | null) => (h ? domains[h] ?? null : null));
  prisma.order.findFirst.mockResolvedValue({ attribution: { funnelId: 'f1', storefrontHost: 'other.example' } });
  prisma.funnel.findFirst.mockResolvedValue({
    steps: [{ stepSlug: 'co', pageId: 'pc' }, { stepSlug: 'ty1', pageId: 'p1' }, { stepSlug: 'ty2', pageId: 'p2' }],
  });
  prisma.page.findMany.mockResolvedValue([{ id: 'p2' }, { id: 'p1' }]);
});

const mount = (domainId: string, host: string, slug: string, isDefault = false) => ({
  slug, domainId, isDefault, domain: { host },
});

describe('resolvePreviousOrderUrl', () => {
  it('prefers the current host, first thank-you step in order', async () => {
    prisma.pageDomain.findMany.mockResolvedValue([mount('d2', 'other.example', 'x'), mount('d1', 'shop.example', '/thanks')]);
    expect(await resolvePreviousOrderUrl('S1', 'shop.example')).toBe('https://shop.example/thanks?orderId=S1');
    expect(prisma.pageDomain.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { pageId: 'p1', tenantId: 't1' } }));
  });

  it('falls back to the order storefront host', async () => {
    prisma.pageDomain.findMany.mockResolvedValue([mount('d2', 'other.example', 'thanks')]);
    expect(await resolvePreviousOrderUrl('S1', 'shop.example')).toBe('https://other.example/thanks?orderId=S1');
  });

  it('falls back to the default mount', async () => {
    prisma.order.findFirst.mockResolvedValue({ attribution: { funnelId: 'f1' } });
    prisma.pageDomain.findMany.mockResolvedValue([mount('d9', 'def.example', 'ty', true)]);
    expect(await resolvePreviousOrderUrl('S1', null)).toBe('https://def.example/ty?orderId=S1');
  });

  it('returns null without funnel, thank-you page or mount', async () => {
    prisma.order.findFirst.mockResolvedValue({ attribution: {} });
    expect(await resolvePreviousOrderUrl('S1', 'shop.example')).toBeNull();
    prisma.order.findFirst.mockResolvedValue({ attribution: { funnelId: 'f1' } });
    prisma.page.findMany.mockResolvedValue([]);
    expect(await resolvePreviousOrderUrl('S1', 'shop.example')).toBeNull();
    prisma.page.findMany.mockResolvedValue([{ id: 'p1' }]);
    prisma.pageDomain.findMany.mockResolvedValue([]);
    expect(await resolvePreviousOrderUrl('S1', 'shop.example')).toBeNull();
  });
});
