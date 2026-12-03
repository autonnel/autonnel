import { beforeEach, describe, expect, it, vi } from 'vitest';

const { pageDomainFindFirst, funnelFindFirst, loaded, assignments } = vi.hoisted(() => ({
  pageDomainFindFirst: vi.fn(),
  funnelFindFirst: vi.fn(),
  loaded: { value: null as unknown },
  assignments: { rows: new Map<string, string>() },
}));

vi.mock('@/modules/platform/infra/prisma-tenant-extension', () => ({
  getTenantPrisma: () => ({
    pageDomain: { findFirst: pageDomainFindFirst },
    funnel: { findFirst: funnelFindFirst },
  }),
}));
vi.mock('@/composition/make-funnel-dashboard', () => ({
  makeFunnelDashboard: () => ({
    experiments: { get: async () => loaded.value },
    assignments: {
      find: async (e: string, t: string) => assignments.rows.get(`${e}:${t}`) ?? null,
      assign: async (e: string, t: string, armId: string) => {
        if (!assignments.rows.has(`${e}:${t}`)) assignments.rows.set(`${e}:${t}`, armId);
      },
    },
  }),
}));

import { resolveEntryExperiment } from './experiment-routing';

const input = { funnelId: 'f1', host: 'A.com', currentPageId: 'lp', currentPageSlug: 'lp', trackingId: 'v1' };
const control = { id: 'arm-a', isControl: true, weight: 0, targetPageId: null, targetFunnelId: null };

function experiment(variant: Record<string, unknown>, ctrlWeight = 0) {
  const arms = [
    { ...control, weight: ctrlWeight },
    { id: 'arm-b', isControl: false, weight: 100, targetPageId: 'lp-b', targetFunnelId: null, ...variant },
  ];
  return { experiment: { id: 'e1', status: 'running', winnerArmId: null }, arms };
}

beforeEach(() => {
  vi.clearAllMocks();
  assignments.rows.clear();
});

describe('resolveEntryExperiment', () => {
  it('redirects to the target slug on the request host', async () => {
    loaded.value = experiment({});
    pageDomainFindFirst.mockResolvedValue({ slug: 'lp-b' });
    expect(await resolveEntryExperiment(input)).toEqual({ experimentId: 'e1', armId: 'arm-b', redirectSlug: 'lp-b' });
    expect(pageDomainFindFirst).toHaveBeenCalledWith({
      where: { pageId: 'lp-b', domain: { host: 'a.com' } },
      select: { slug: true },
    });
  });

  it('assigns and stamps control when the variant page is not attached to the request host', async () => {
    loaded.value = experiment({}, 1);
    pageDomainFindFirst.mockResolvedValue(null);
    expect(await resolveEntryExperiment(input)).toEqual({ experimentId: 'e1', armId: 'arm-a', redirectSlug: null });
    expect(assignments.rows.get('e1:v1')).toBe('arm-a');
  });

  it('stamps control for a visitor already assigned the variant on another host', async () => {
    loaded.value = experiment({}, 1);
    assignments.rows.set('e1:v1', 'arm-b');
    pageDomainFindFirst.mockResolvedValue(null);
    const r = await resolveEntryExperiment(input);
    expect(r).toEqual({ experimentId: 'e1', armId: 'arm-a', redirectSlug: null });
    expect(assignments.rows.get('e1:v1')).toBe('arm-b');
  });

  it('resolves a funnel arm by its entry page id and checks the host', async () => {
    loaded.value = experiment({ targetPageId: null, targetFunnelId: 'f2' }, 1);
    funnelFindFirst.mockResolvedValue({ steps: [{ pageId: 'lp-f2' }] });
    pageDomainFindFirst.mockResolvedValue(null);
    const r = await resolveEntryExperiment(input);
    expect(r?.armId).toBe('arm-a');
    expect(pageDomainFindFirst.mock.calls[0][0].where.pageId).toBe('lp-f2');
  });
});
