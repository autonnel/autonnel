import { describe, it, expect, vi, beforeEach } from 'vitest';

const funnelFindUnique = vi.fn();
const loadPageHosts = vi.fn();

vi.mock('@/modules/platform/infra/prisma-tenant-extension', () => ({
  getTenantPrisma: () => ({ funnel: { findUnique: funnelFindUnique } }),
}));
vi.mock('@/composition/make-funnel-dashboard', () => ({
  makeFunnelDashboard: () => ({ funnels: { list: async () => [{ id: 'f1' }] } }),
}));
vi.mock('@/composition/analytics/make-stats', () => ({ loadStatsData: vi.fn() }));
vi.mock('@/lib/stats/funnel-aggregate', () => ({ buildFunnel: vi.fn() }));
vi.mock('@/lib/services/page-import/cf-browser-rendering', () => ({
  isBrowserRenderingConfigured: vi.fn(),
  fetchScreenshot: vi.fn(),
}));
vi.mock('@/lib/storefront/sibling-hosts', () => ({ loadPageHosts: (ids: string[]) => loadPageHosts(ids) }));

import { resolvePageScreenshotUrl } from './analyst-deps';

const steps = [
  { stepSlug: 'lp', pageId: 'p_lp' },
  { stepSlug: 'buy', pageId: 'p_co' },
];

describe('resolvePageScreenshotUrl', () => {
  beforeEach(() => {
    funnelFindUnique.mockReset().mockResolvedValue({ steps });
    loadPageHosts.mockReset().mockImplementation(async (ids: string[]) =>
      new Map(ids.map((id) => [id, id === 'p_co' ? ['b.com', 'a.com'] : []])),
    );
  });

  it('uses the target step page host for a funnel step', async () => {
    expect(await resolvePageScreenshotUrl({ funnelId: 'f1', step: 'buy' })).toBe('https://b.com/n/f1/buy');
  });

  it('uses the page host for a pageId', async () => {
    expect(await resolvePageScreenshotUrl({ pageId: 'p_co' })).toBe('https://b.com/n/f1/buy');
  });

  it('returns null when the page has no host', async () => {
    expect(await resolvePageScreenshotUrl({ funnelId: 'f1' })).toBeNull();
    expect(await resolvePageScreenshotUrl({ pageId: 'p_lp' })).toBeNull();
  });
});
