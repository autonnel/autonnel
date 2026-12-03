import { describe, it, expect, beforeEach, vi } from 'vitest';

// A key acts as its creator. Explicit grants may only narrow that, never name something the
// creator lacks; key management is scoped to the caller's own keys.
const state = vi.hoisted(() => ({
  issued: undefined as { ownerUserId: string; scope: { toArray(): string[] } | null } | undefined,
  listActor: undefined as { userId: string; canManageAll: boolean } | undefined,
  revokeError: null as Error | null,
}));

vi.mock('@/composition/identity-deps', () => ({ resolveIdentityDeps: () => ({}) }));
vi.mock('@/lib/db', () => ({ getBasePrisma: () => ({ user: { findMany: async () => [{ id: 'u1', name: 'Ana', email: 'ana@x.io' }] } }) }));
vi.mock('@/composition/make-identity', () => ({
  makeIdentity: () => ({
    apiKeys: {
      issue: async (input: { ownerUserId: string; scope: { toArray(): string[] } | null }) => {
        state.issued = input;
        return { id: 'k1', prefix: 'sk_test01', plaintext: 'sk_test01_secret' };
      },
      list: async (actor: { userId: string; canManageAll: boolean }) => {
        state.listActor = actor;
        return [
          { id: 'k1', name: 'bot', prefix: 'ak_1234567', ownerUserId: 'u1', writeAccess: true, isActive: true, expiresAt: null, createdAt: new Date(0) },
          { id: 'k2', name: null, prefix: 'ak_7654321', ownerUserId: null, writeAccess: false, isActive: true, expiresAt: null, createdAt: new Date(0) },
        ];
      },
      revoke: async () => {
        if (state.revokeError) throw state.revokeError;
      },
    },
  }),
}));

import { GET, POST, DELETE } from './index';
import { runWithContext } from '@/modules/identity/infra/als-tenant-context';
import { PermissionSet } from '@/modules/identity/domain/permission-set';
import { toFeatureKey } from '@/modules/identity/domain/feature-key';
import { ApiKeyNotFoundError } from '@/modules/identity/application/api-key-service';

function ctx(method: string, body?: unknown, query = '') {
  return {
    request: new Request(`http://test/api/api-keys${query}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    params: {},
    locals: {},
  } as never;
}

function asUser(features: string[]) {
  return {
    kind: 'user' as const,
    userId: 'u1',
    tenantId: 'default',
    permissions: PermissionSet.of(features.map(toFeatureKey)),
  };
}

const as = (features: string[], fn: () => Promise<unknown>) =>
  runWithContext({ tenantId: 'default', principal: asUser(features) }, fn as () => Promise<Response>) as Promise<Response>;
const issueAs = (features: string[], body: unknown) => as(features, async () => POST(ctx('POST', body)));

beforeEach(() => {
  state.issued = undefined;
  state.listActor = undefined;
  state.revokeError = null;
});

describe('POST /api/api-keys', () => {
  it('omitted grants: the key is owned by the creator and acts with their live permissions (no ceiling)', async () => {
    const res = await issueAs(['API_KEYS', 'ORDERS'], { name: 'bot' });
    expect(res.status).toBe(201);
    expect(state.issued!.ownerUserId).toBe('u1');
    expect(state.issued!.scope).toBeNull();
  });

  it('requesting ORDERS without holding ORDERS is rejected', async () => {
    const res = await issueAs(['API_KEYS'], { name: 'bot', grants: ['ORDERS'] });
    expect(res.status).toBe(403);
    expect(state.issued).toBeUndefined();
  });

  it('requesting a subset the creator holds becomes the key ceiling', async () => {
    const res = await issueAs(['API_KEYS', 'ORDERS', 'PAGES'], { name: 'bot', grants: ['ORDERS'] });
    expect(res.status).toBe(201);
    expect(state.issued!.scope!.toArray()).toEqual([toFeatureKey('ORDERS')]);
  });

  it('explicit empty grants still produce an empty ceiling', async () => {
    const res = await issueAs(['API_KEYS', 'ORDERS'], { name: 'locked', grants: [] });
    expect(res.status).toBe(201);
    expect(state.issued!.scope!.toArray()).toEqual([]);
  });
});

describe('GET /api/api-keys', () => {
  it('lists as the caller; Settings: Users makes them a key manager', async () => {
    await as(['API_KEYS'], async () => GET(ctx('GET')));
    expect(state.listActor).toMatchObject({ userId: 'u1', canManageAll: false });
    const res = await as(['API_KEYS', 'SETTINGS_USERS'], async () => GET(ctx('GET')));
    expect(state.listActor).toMatchObject({ userId: 'u1', canManageAll: true });
    const body = (await res.json()) as { apiKeys: Array<{ id: string; owner: string | null; mine: boolean }> };
    expect(body.apiKeys.map((k) => [k.id, k.owner, k.mine])).toEqual([
      ['k1', 'Ana', true],
      ['k2', null, false],
    ]);
  });
});

describe('DELETE /api/api-keys', () => {
  it('a key the caller may not touch answers 404', async () => {
    state.revokeError = new ApiKeyNotFoundError();
    const res = await as(['API_KEYS'], async () => DELETE(ctx('DELETE', undefined, '?id=k9')));
    expect(res.status).toBe(404);
  });
});
