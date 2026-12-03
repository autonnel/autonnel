import { describe, it, expect, vi } from 'vitest';

const list = vi.fn();
vi.mock('@/composition/make-funnel-dashboard', () => ({ makeFunnelDashboard: () => ({ funnels: { list } }) }));
vi.mock('@/modules/identity/application/principal-resolution', () => ({
  requireFeature: vi.fn(),
  ForbiddenError: class ForbiddenError extends Error {},
}));
vi.mock('@/modules/identity/domain/feature-key', () => ({ toFeatureKey: (k: string) => k }));

import { GET, countTags } from './tags';

describe('GET /api/funnel/tags', () => {
  it('counts funnels per tag case-insensitively, sorted', () => {
    expect(countTags([{ tags: ['vip', 'Hair'] }, { tags: ['VIP'] }, { tags: [] }])).toEqual([
      { tag: 'Hair', count: 1 },
      { tag: 'vip', count: 2 },
    ]);
  });

  it('returns the tag list', async () => {
    list.mockResolvedValue([{ tags: ['b'] }, { tags: ['a', 'b'] }]);
    const res = await GET({ request: new Request('http://test/api/funnel/tags'), params: {}, locals: {} } as never);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ tags: [{ tag: 'a', count: 1 }, { tag: 'b', count: 2 }] });
  });
});
