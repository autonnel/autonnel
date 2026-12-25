import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ duplicate: vi.fn(), get: vi.fn(), assign: vi.fn() }));
vi.mock('@/composition/make-funnel-dashboard', () => ({ makeFunnelDashboard: () => ({ funnels: { duplicate: h.duplicate, get: h.get } }) }));
vi.mock('@/composition/default-funnel-url', () => ({ assignDefaultFunnelUrl: h.assign }));
vi.mock('@/modules/identity/application/principal-resolution', () => ({
  requireFeature: vi.fn(),
  ForbiddenError: class ForbiddenError extends Error {},
}));

import { POST } from './[funnelId]/duplicate';

const row = { id: 'f2', name: 'Copy', description: null, tags: [], attributes: {}, url: null, createdAt: new Date(0), updatedAt: new Date(0) };
const call = (body: unknown) =>
  (POST as any)({
    request: new Request('http://x/api/funnel/f1/duplicate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    params: { funnelId: 'f1' },
    locals: {},
  });

beforeEach(() => {
  vi.clearAllMocks();
  h.duplicate.mockResolvedValue(row);
  h.get.mockResolvedValue({ ...row, url: { domainId: null, domain: 'shop.com', path: 'lp-2' } });
});

describe('duplicate funnel', () => {
  it('gives a copy its own URL', async () => {
    const res = await call({});
    expect(res.status).toBe(201);
    expect(h.assign).toHaveBeenCalledWith('f2');
    expect((await res.json()).url).toEqual({ domain: 'shop.com', path: 'lp-2', followsPage: true });
  });

  it('leaves an experiment variant without one', async () => {
    expect((await call({ asArm: true })).status).toBe(201);
    expect(h.duplicate).toHaveBeenCalledWith('f1', { clonePages: true });
    expect(h.assign).not.toHaveBeenCalled();
  });
});
