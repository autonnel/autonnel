import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ steps: [] as Array<{ pageId: string }>, types: {} as Record<string, string> }));

vi.mock('./db', () => ({
  getBasePrisma: () => ({
    funnel: { findMany: async () => [{ steps: h.steps }] },
    page: { findMany: async () => Object.entries(h.types).map(([id, type]) => ({ id, type })) },
  }),
}));
vi.mock('./repositories/tenant-helpers', () => ({ withTenantWhere: (w: unknown) => w }));

import { lastUpsellInChain } from './funnel-next-step';

beforeEach(() => {
  h.types = { co: 'CHECKOUT', u1: 'UPSELL', u2: 'UPSELL', ty: 'THANKYOU' };
  h.steps = [{ pageId: 'ty' }, { pageId: 'u1' }, { pageId: 'co' }, { pageId: 'u2' }];
});

describe('lastUpsellInChain', () => {
  it('walks to the last upsell in workflow order', async () => {
    expect(await lastUpsellInChain('u1', 'f1')).toBe('u2');
  });

  it('returns the page itself when it is the last upsell', async () => {
    expect(await lastUpsellInChain('u2', 'f1')).toBe('u2');
  });

  it('returns the page itself when it is not in the funnel', async () => {
    expect(await lastUpsellInChain('other', 'f1')).toBe('other');
  });
});
