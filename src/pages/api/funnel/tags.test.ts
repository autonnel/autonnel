import { describe, it, expect, vi } from 'vitest';

const list = vi.fn();
const keys = vi.fn();
vi.mock('@/composition/make-funnel-dashboard', () => ({ makeFunnelDashboard: () => ({ funnels: { list } }) }));
const overview = vi.fn();
vi.mock('@/composition/make-tags', () => ({ makeTags: () => ({ keys, overview }) }));
vi.mock('@/modules/identity/application/principal-resolution', () => ({
  requireFeature: vi.fn(),
  ForbiddenError: class ForbiddenError extends Error {},
}));
vi.mock('@/modules/identity/domain/feature-key', () => ({ toFeatureKey: (k: string) => k }));

import { GET } from './tags';

const counts = (funnel: number, order = 0) => ({ funnel, order, ad_account: 0 });
const call = async () => (await GET({ request: new Request('http://test/api/funnel/tags'), params: {}, locals: {} } as never)).json();

describe('GET /api/funnel/tags', () => {
  it('returns the funnel keys with counted values', async () => {
    const project = { id: 'k1', name: 'Project', multi: false, requiredOn: ['funnel'], isDefault: false, appliesTo: ['funnel'] };
    keys.mockResolvedValue([project]);
    overview.mockResolvedValue([{ ...project, values: [{ id: 'v1', value: 'B', counts: counts(1) }] }]);
    list.mockResolvedValue([{ attributes: { Project: ['B'] } }, { attributes: {} }]);
    expect(await call()).toEqual({ keys: [project], groups: [{ key: 'Project', single: true, options: [{ value: 'B', count: 1 }], unset: 1 }] });
    expect(keys).toHaveBeenCalledWith('funnel');
  });

  it('offers every listed value of a restricted key, not only the ones on visible funnels', async () => {
    const project = { id: 'k1', name: 'Project', multi: false, requiredOn: [], isDefault: false, appliesTo: ['funnel'], restricted: true };
    const owner = { id: 'k2', name: 'Owner', multi: false, requiredOn: [], isDefault: false, appliesTo: ['funnel'] };
    keys.mockResolvedValue([project, owner]);
    list.mockResolvedValue([{ attributes: { Project: ['B'], Owner: ['Maria'] } }]);
    overview.mockResolvedValue([
      { ...project, values: [{ id: 'v1', value: 'A', counts: counts(0) }, { id: 'v2', value: 'B', counts: counts(1) }] },
      { ...owner, values: [{ id: 'v3', value: 'Maria', counts: counts(1) }, { id: 'v4', value: 'Hidden', counts: counts(2) }] },
    ]);
    const { groups } = (await call()) as { groups: Array<{ options: unknown }> };
    expect(groups[0]).toEqual({ key: 'Project', single: true, restricted: true, options: [{ value: 'A' }, { value: 'B' }] });
    expect(groups[1].options).toEqual([{ value: 'Maria', count: 1 }]);
  });

  it('offers free-text values nothing uses yet, but not values only on funnels this person cannot see or on orders', async () => {
    const project = { id: 'k1', name: 'project', multi: false, requiredOn: [], isDefault: false, appliesTo: ['funnel', 'order'] };
    keys.mockResolvedValue([project]);
    list.mockResolvedValue([{ attributes: { project: ['网盟'] } }]);
    overview.mockResolvedValue([
      {
        ...project,
        values: [
          { id: 'v1', value: '网盟', counts: counts(1) },
          { id: 'v2', value: '自发货', counts: counts(0) },
          { id: 'v3', value: 'Hidden', counts: counts(3) },
          { id: 'v4', value: 'OrderOnly', counts: counts(0, 2) },
        ],
      },
    ]);
    const { groups } = (await call()) as { groups: Array<{ options: unknown }> };
    expect(groups[0].options).toEqual([{ value: '网盟', count: 1 }, { value: '自发货', count: 0 }]);
  });
});
