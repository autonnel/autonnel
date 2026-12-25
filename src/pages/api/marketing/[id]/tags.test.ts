import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TagValidationError } from '@/lib/funnels/tags';

const h = vi.hoisted(() => ({ set: vi.fn(), count: vi.fn() }));
vi.mock('@/composition/make-tags', () => ({ makeTags: () => ({ set: h.set }) }));
vi.mock('@/modules/platform/infra/prisma-tenant-extension', () => ({ getTenantPrisma: () => ({ adAccountConnection: { count: h.count } }) }));

import { PUT } from './tags';
import { runWithContext } from '@/modules/identity/infra/als-tenant-context';
import { PermissionSet } from '@/modules/identity/domain/permission-set';
import { toFeatureKey } from '@/modules/identity/domain/feature-key';

const call = (body: unknown, features = ['MARKETING']) => {
  const request = new Request('http://admin.test/api/marketing/c1/tags', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const principal = { kind: 'user' as const, userId: 'u1', tenantId: 'default', permissions: PermissionSet.of(features.map(toFeatureKey)) };
  return runWithContext({ tenantId: 'default', principal }, () => (PUT as any)({ request, params: { id: 'c1' }, locals: {} })) as Promise<Response>;
};

beforeEach(() => {
  vi.resetAllMocks();
  h.count.mockResolvedValue(1);
});

describe('PUT /api/marketing/:id/tags', () => {
  it('stores the attributes sent', async () => {
    h.set.mockResolvedValue({ Project: ['A'] });
    const res = await call({ attributes: { Project: ['A'] } });
    expect(await res.json()).toEqual({ attributes: { Project: ['A'] } });
    expect(h.set).toHaveBeenCalledWith('ad_account', 'c1', { Project: ['A'] });
  });

  it('needs the marketing permission', async () => {
    expect((await call({ attributes: {} }, ['FUNNELS'])).status).toBe(403);
  });

  it('answers 404 for an unknown account and 400 for bad input', async () => {
    h.set.mockRejectedValue(new TagValidationError('Unknown tag key "X"'));
    const bad = await call({ attributes: { X: ['1'] } });
    expect([bad.status, ((await bad.json()) as { error: string }).error]).toEqual([400, 'Unknown tag key "X"']);
    expect((await call({})).status).toBe(400);
    h.count.mockResolvedValue(0);
    expect((await call({ attributes: {} })).status).toBe(404);
  });
});
