import { describe, it, expect, vi } from 'vitest';

// Audit rows are covered by the *.audit tests; here they would only hit the dummy test database.
vi.mock('@/lib/audit/record', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audit/record')>()),
  recordAudit: () => undefined,
}));
import { ApiKeyService, ApiKeyNotFoundError } from './api-key-service';
import { PermissionSet } from '../domain/permission-set';
import { ApiClientCredential, ApiKeyStatus } from '../domain/api-client-credential';
import { toFeatureKey } from '../domain/feature-key';

function credential(id: string, ownerUserId: string | null, status = ApiKeyStatus.Active) {
  return ApiClientCredential.rehydrate({
    id, name: id, prefix: `ak_${id}`, status, ownerUserId,
    scope: null, writeAccess: false, expiresAt: null,
    createdAt: new Date('2020-01-01T00:00:00Z'),
  });
}

function service(keys: ApiClientCredential[] = []) {
  const repo = { findByHashGlobal: vi.fn(), listByTenant: vi.fn().mockResolvedValue(keys), save: vi.fn() };
  const secrets = {
    generatePlaintext: vi.fn().mockReturnValue('ak_live.SECRET'),
    hashSecret: vi.fn().mockResolvedValue('HASHED'),
    constantTimeEquals: vi.fn(),
  };
  const svc = new ApiKeyService(repo as any, secrets as any, { publish: vi.fn() } as any, { now: () => new Date('2020-06-01T00:00:00Z') } as any);
  return { svc, repo };
}

const alice = { userId: 'alice', canManageAll: false };
const manager = { userId: 'boss', canManageAll: true };

describe('ApiKeyService.issue', () => {
  it('returns plaintext once, persists only the hash and records the owner', async () => {
    const { svc, repo } = service();
    const result = await svc.issue({ ownerUserId: 'alice', scope: PermissionSet.of([toFeatureKey('ORDERS')]), writeAccess: false });
    expect(result.plaintext).toBe('ak_live.SECRET');
    expect(repo.save).toHaveBeenCalledTimes(1);
    expect(repo.save.mock.calls[0][1]).toBe('HASHED');
    expect(repo.save.mock.calls[0][0].ownerUserId).toBe('alice');
  });
});

describe('ApiKeyService.list', () => {
  const keys = [credential('mine', 'alice'), credential('theirs', 'bob'), credential('orphan', null), credential('gone', 'alice', ApiKeyStatus.Revoked)];

  it('shows a member only their own live keys', async () => {
    const { svc } = service(keys);
    expect((await svc.list(alice)).map((k) => k.id)).toEqual(['mine']);
  });

  it('shows a key manager every live key, ownerless ones included', async () => {
    const { svc } = service(keys);
    expect((await svc.list(manager)).map((k) => k.id)).toEqual(['mine', 'theirs', 'orphan']);
  });
});

describe('ApiKeyService management', () => {
  it('only the owner may change write access, even for a key manager', async () => {
    const { svc, repo } = service([credential('theirs', 'bob')]);
    await expect(svc.setWriteAccess(manager, 'theirs', true)).rejects.toBeInstanceOf(ApiKeyNotFoundError);
    await svc.setWriteAccess({ userId: 'bob', canManageAll: false }, 'theirs', true);
    expect(repo.save).toHaveBeenCalledTimes(1);
    expect(repo.save.mock.calls[0][0].writeAccess).toBe(true);
  });

  it('a member cannot revoke someone else key; a key manager can', async () => {
    const { svc, repo } = service([credential('theirs', 'bob')]);
    await expect(svc.revoke(alice, 'theirs')).rejects.toBeInstanceOf(ApiKeyNotFoundError);
    expect(repo.save).not.toHaveBeenCalled();
    await svc.revoke(manager, 'theirs');
    expect(repo.save.mock.calls[0][0].status).toBe(ApiKeyStatus.Revoked);
  });
});
