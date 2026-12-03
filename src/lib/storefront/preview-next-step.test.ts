import { beforeEach, describe, expect, it, vi } from 'vitest';

const { funnelFindMany, pageFindMany } = vi.hoisted(() => ({ funnelFindMany: vi.fn(), pageFindMany: vi.fn() }));

vi.mock('@/modules/platform/infra/prisma-tenant-extension', () => ({
  getTenantPrisma: () => ({ funnel: { findMany: funnelFindMany }, page: { findMany: pageFindMany } }),
}));

import { previewNextStepUrl } from './preview-next-step';

beforeEach(() => {
  vi.clearAllMocks();
  funnelFindMany.mockResolvedValue([{ id: 'f1', steps: [{ pageId: 'lp' }, { pageId: 'ty' }, { pageId: 'co' }] }]);
  pageFindMany.mockResolvedValue([
    { id: 'lp', type: 'LANDING', slug: 'lp' },
    { id: 'co', type: 'CHECKOUT', slug: '/checkout' },
    { id: 'ty', type: 'THANKYOU', slug: 'thanks' },
  ]);
});

describe('previewNextStepUrl', () => {
  it('links the next workflow step by page id so preview resolves the exact page', async () => {
    expect(await previewNextStepUrl('lp', null)).toBe('/preview/checkout?pageId=co&funnelId=f1');
  });

  it('scopes to the query funnel when given', async () => {
    await previewNextStepUrl('lp', 'f1');
    expect(funnelFindMany.mock.calls[0][0].where).toEqual({ id: 'f1' });
  });

  it('returns null on the last step or outside any funnel', async () => {
    expect(await previewNextStepUrl('ty', null)).toBeNull();
    expect(await previewNextStepUrl('other', null)).toBeNull();
  });
});
