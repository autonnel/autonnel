import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TagValidationError } from '@/lib/funnels/tags';

const svc = vi.hoisted(() => ({ list: vi.fn(), keys: vi.fn(async () => []), groups: vi.fn(async () => []), set: vi.fn(), setAttributes: vi.fn(), bulk: vi.fn() }));

vi.mock('@/composition/make-order-fulfillment', () => ({ makeOrderFulfillment: () => ({ orderTags: svc }) }));
vi.mock('@/composition/order-fulfillment-deps', () => ({ buildOrderFulfillmentDeps: () => ({}) }));

import { GET } from '../tags';
import { POST } from '../tags/bulk';
import { PUT } from '../[orderId]/tags';
import { runWithContext } from '@/modules/identity/infra/als-tenant-context';
import { PermissionSet } from '@/modules/identity/domain/permission-set';
import { toFeatureKey } from '@/modules/identity/domain/feature-key';

const asUser = (features: string[]) => ({
  kind: 'user' as const,
  userId: 'u1',
  tenantId: 'default',
  permissions: PermissionSet.of(features.map(toFeatureKey)),
});

function call(handler: unknown, method: string, path: string, body?: unknown, params = {}, features = ['ORDERS']) {
  const request = new Request(`http://admin.test${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const ctx = { request, url: new URL(request.url), params, locals: {} } as never;
  return runWithContext({ tenantId: 'default', principal: asUser(features) }, () => (handler as (c: never) => Promise<Response>)(ctx)) as Promise<Response>;
}

beforeEach(() => {
  svc.list.mockReset();
  svc.set.mockReset();
  svc.bulk.mockReset();
});

describe('order tag routes', () => {
  it('GET returns the known tags', async () => {
    svc.list.mockResolvedValue(['VIP', 'late']);
    const res = await call(GET, 'GET', '/api/order/tags');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ tags: ['VIP', 'late'], keys: [], groups: [] });
  });

  it('PUT returns the stored tags', async () => {
    svc.set.mockResolvedValue({ state: 'OK', tags: ['VIP'], attributes: { name: ['VIP'] } });
    const res = await call(PUT, 'PUT', '/api/order/o1/tags', { tags: ['vip'] }, { orderId: 'o1' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ tags: ['VIP'], attributes: { name: ['VIP'] } });
    expect(svc.set).toHaveBeenCalledWith('o1', ['vip']);
  });

  it('PUT with attributes sets the keys sent', async () => {
    svc.setAttributes.mockResolvedValue({ state: 'OK', tags: [], attributes: { Reason: ['late'] } });
    const res = await call(PUT, 'PUT', '/api/order/o1/tags', { attributes: { Reason: ['late'] } }, { orderId: 'o1' });
    expect(await res.json()).toEqual({ tags: [], attributes: { Reason: ['late'] } });
    expect(svc.setAttributes).toHaveBeenCalledWith('o1', { Reason: ['late'] });
  });

  it('PUT on an unknown order is 404', async () => {
    svc.set.mockResolvedValue({ state: 'NOT_FOUND' });
    expect((await call(PUT, 'PUT', '/api/order/x/tags', { tags: ['a'] }, { orderId: 'x' })).status).toBe(404);
  });

  it('PUT with invalid tags is 400 with the message', async () => {
    svc.set.mockRejectedValue(new TagValidationError('An order can have at most 20 tags'));
    const res = await call(PUT, 'PUT', '/api/order/o1/tags', { tags: [] }, { orderId: 'o1' });
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toContain('An order can have at most 20 tags');
  });

  it('POST bulk returns updated and skipped', async () => {
    svc.bulk.mockResolvedValue({ updated: ['o1'], skipped: [{ id: 'o2', reason: 'TOO_MANY_TAGS' }] });
    const res = await call(POST, 'POST', '/api/order/tags/bulk', { orderIds: ['o1', 'o2'], add: ['x'] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ updated: ['o1'], skipped: [{ id: 'o2', reason: 'TOO_MANY_TAGS' }] });
    expect(svc.bulk).toHaveBeenCalledWith({ orderIds: ['o1', 'o2'], add: ['x'] });
  });

  it('POST bulk with invalid input is 400', async () => {
    svc.bulk.mockRejectedValue(new TagValidationError('At most 100 orders per call'));
    expect((await call(POST, 'POST', '/api/order/tags/bulk', { orderIds: [] })).status).toBe(400);
  });

  it('all three need the ORDERS feature', async () => {
    expect((await call(GET, 'GET', '/api/order/tags', undefined, {}, [])).status).toBe(403);
    expect((await call(PUT, 'PUT', '/api/order/o1/tags', { tags: [] }, { orderId: 'o1' }, [])).status).toBe(403);
    expect((await call(POST, 'POST', '/api/order/tags/bulk', { orderIds: ['o1'], add: ['x'] }, {}, [])).status).toBe(403);
  });
});
