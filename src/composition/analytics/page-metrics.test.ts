import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ query: vi.fn(), layouts: vi.fn() }));

vi.mock('@/lib/db', () => ({ getBasePrisma: () => ({ $queryRawUnsafe: h.query }) }));
vi.mock('@/lib/tenant/context', () => ({ getCurrentTenantId: () => 't1' }));
vi.mock('@/lib/currency/settings', () => ({ getCurrencySettings: async () => ({ reportingCurrency: 'USD' }) }));
vi.mock('./make-stats', () => ({ loadLandingLayouts: h.layouts }));

import { loadPageMetrics } from './page-metrics';

const base = { start: new Date('2026-11-01T00:00:00Z'), end: new Date('2026-11-02T00:00:00Z'), clickIdOnly: false, visible: { all: true } as const };

beforeEach(() => {
  vi.clearAllMocks();
  h.query.mockImplementation(async (sql: string) =>
    sql.includes('FROM "funnels"')
      ? [{ id: 'f1', name: 'One' }, { id: 'f2', name: 'Two' }]
      : []);
  h.layouts.mockResolvedValue([]);
});

vi.mock('../make-tags', () => ({
  makeTags: () => ({
    keys: async () => [
      { id: 'k0', name: 'name', multi: true, requiredOn: [], isDefault: true, appliesTo: ['funnel'] },
      { id: 'k1', name: 'Project', multi: false, requiredOn: [], isDefault: false, appliesTo: ['funnel'] },
    ],
    attributesOf: async () => new Map([['f1', { name: ['vip'] }], ['f2', { Project: ['A'] }]]),
  }),
}));

describe('loadPageMetrics tags', () => {
  it('returns nothing when no funnel carries the tags', async () => {
    const out = await loadPageMetrics({ ...base, tags: ['nope'] });
    expect(out.sites).toEqual([]);
    expect(h.layouts).not.toHaveBeenCalled();
  });

  it('keeps only tagged funnels, ignoring case', async () => {
    await loadPageMetrics({ ...base, tags: ['VIP'] });
    expect(h.layouts).toHaveBeenCalledWith(['f1']);
  });

  it('keeps every visible funnel without tags', async () => {
    await loadPageMetrics(base);
    expect(h.layouts).toHaveBeenCalledWith(['f1', 'f2']);
  });
});
