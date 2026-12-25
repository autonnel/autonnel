import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TagValidationError } from '@/lib/funnels/tags';

const svc = vi.hoisted(() => ({
  types: vi.fn(() => ['funnel', 'order', 'ad_account', 'plugin:test-thing'].map((id) => ({ id, label: id, plural: id, requirable: id === 'funnel' }))),
  overview: vi.fn(async () => []), createKey: vi.fn(), updateKey: vi.fn(), deleteKey: vi.fn(), reorderKeys: vi.fn(),
  renameValue: vi.fn(), deleteValue: vi.fn(), moveValues: vi.fn(),
}));
vi.mock('@/composition/make-tags', () => ({ makeTags: () => svc }));

import { GET, POST, PUT as ORDER } from './index';
import { DELETE as DELETE_KEY, PUT as PUT_KEY } from './[keyId]';
import { DELETE as DELETE_VALUE, PUT as PUT_VALUE } from './values/[valueId]';
import { POST as MOVE } from './values/move';
import { runWithContext } from '@/modules/identity/infra/als-tenant-context';
import { PermissionSet } from '@/modules/identity/domain/permission-set';
import { toFeatureKey } from '@/modules/identity/domain/feature-key';

const call = (handler: unknown, method: string, body?: unknown, params = {}, features = ['SETTINGS_TAGS']) => {
  const request = new Request('http://admin.test/api/settings/tags', {
    method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const principal = { kind: 'user' as const, userId: 'u1', tenantId: 'default', permissions: PermissionSet.of(features.map(toFeatureKey)) };
  return runWithContext({ tenantId: 'default', principal }, () =>
    (handler as (c: never) => Promise<Response>)({ request, params, locals: {} } as never)) as Promise<Response>;
};

const routes: Array<[string, unknown, string, unknown, object]> = [
  ['list', GET, 'GET', undefined, {}],
  ['create', POST, 'POST', { name: 'A', appliesTo: ['funnel'] }, {}],
  ['reorder', ORDER, 'PUT', { order: ['a'] }, {}],
  ['update key', PUT_KEY, 'PUT', { name: 'B' }, { keyId: 'k' }],
  ['delete key', DELETE_KEY, 'DELETE', undefined, { keyId: 'k' }],
  ['rename value', PUT_VALUE, 'PUT', { value: 'x' }, { valueId: 'v' }],
  ['delete value', DELETE_VALUE, 'DELETE', undefined, { valueId: 'v' }],
  ['move values', MOVE, 'POST', { valueIds: ['v'], toKeyId: 'k' }, {}],
];

beforeEach(() => vi.clearAllMocks());

describe('tag settings routes', () => {
  it.each(routes)('%s needs settings.tags', async (_name, handler, method, body, params) => {
    expect((await call(handler, method, body, params, ['FUNNELS', 'ORDERS', 'SETTINGS'])).status).toBe(403);
    for (const { types: _types, ...writes } of [svc]) for (const fn of Object.values(writes)) expect(fn).not.toHaveBeenCalled();
    expect((await call(handler, method, body, params)).status).toBe(200);
  });

  it('turns validation errors into 400 with the message', async () => {
    svc.createKey.mockRejectedValueOnce(new TagValidationError('Key name is required'));
    const res = await call(POST, 'POST', { name: '', appliesTo: [] });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('Key name is required');
  });

  it('returns the taggable types and accepts a registered plugin type', async () => {
    const body = (await (await call(GET, 'GET')).json()) as { types: Array<{ id: string }> };
    expect(body.types.map((t) => t.id)).toEqual(['funnel', 'order', 'ad_account', 'plugin:test-thing']);
    expect((await call(POST, 'POST', { name: 'A', appliesTo: ['plugin:test-thing'] })).status).toBe(200);
    expect(svc.createKey).toHaveBeenCalledWith(expect.objectContaining({ appliesTo: ['plugin:test-thing'] }));
    expect((await call(PUT_KEY, 'PUT', { appliesTo: ['plugin:test-thing'] }, { keyId: 'k' })).status).toBe(200);
  });

  it('refuses a type that is not registered', async () => {
    for (const type of ['nope', 'plugin:gone']) {
      expect((await call(POST, 'POST', { name: 'A', appliesTo: [type] })).status).toBe(400);
      expect((await call(PUT_KEY, 'PUT', { appliesTo: [type] }, { keyId: 'k' })).status).toBe(400);
    }
    expect(svc.createKey).not.toHaveBeenCalled();
  });

  it('rejects a malformed body instead of failing', async () => {
    expect((await call(MOVE, 'POST', { valueIds: 'v' })).status).toBe(400);
    expect((await call(ORDER, 'PUT', {})).status).toBe(400);
    expect((await call(POST, 'POST', { name: 'A', appliesTo: 'funnel' })).status).toBe(400);
  });

  it('returns the conflicts of a move', async () => {
    const result = { moved: 1, conflicts: [{ entity: 'funnel', id: 'f', label: 'F', value: 'x' }] };
    svc.moveValues.mockResolvedValue(result);
    expect(await (await call(MOVE, 'POST', { valueIds: ['v'], toKeyId: 'k' })).json()).toEqual(result);
    expect(svc.moveValues).toHaveBeenCalledWith(['v'], 'k');
  });
});
