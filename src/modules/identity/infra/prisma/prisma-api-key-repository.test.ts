import { describe, it, expect, vi } from 'vitest';
import { PrismaApiKeyRepository, OWNER_SCOPE } from './prisma-api-key-repository';
import { ApiClientCredential, ApiKeyStatus } from '../../domain/api-client-credential';
import { PermissionSet } from '../../domain/permission-set';
import { toFeatureKey } from '../../domain/feature-key';

const row = (scope: string[], userId: string | null = 'u1') => ({
  id: 'k1', tenantId: 't1', userId, name: null, prefix: 'ak_x', status: 'active',
  scope, writeAccess: false, expiresAt: null, createdAt: null,
});

function repoWith(found: unknown) {
  const raw = { apiKey: { findFirst: vi.fn().mockResolvedValue(found) } };
  const scoped = { apiKey: { findMany: vi.fn(), upsert: vi.fn() } };
  return { repo: new PrismaApiKeyRepository(raw, scoped), scoped };
}

describe('PrismaApiKeyRepository', () => {
  it('reads the owner and treats the owner marker as "no ceiling"', async () => {
    const { repo } = repoWith(row([OWNER_SCOPE]));
    const found = await repo.findByHashGlobal('h');
    expect(found!.credential.ownerUserId).toBe('u1');
    expect(found!.credential.scope).toBeNull();
  });

  it('keeps a stored grant list as the ceiling', async () => {
    const { repo } = repoWith(row(['ORDERS'], null));
    const found = await repo.findByHashGlobal('h');
    expect(found!.credential.ownerUserId).toBeNull();
    expect(found!.credential.scope!.toArray()).toEqual([toFeatureKey('ORDERS')]);
  });

  it('writes the owner and the marker for a key without a ceiling', async () => {
    const { repo, scoped } = repoWith(null);
    const key = ApiClientCredential.rehydrate({
      id: 'k1', prefix: 'ak_x', status: ApiKeyStatus.Active, ownerUserId: 'u1', scope: null, writeAccess: false, expiresAt: null,
    });
    await repo.save(key, 'hash');
    expect(scoped.apiKey.upsert.mock.calls[0][0].create).toMatchObject({ userId: 'u1', scope: [OWNER_SCOPE], keyHash: 'hash' });

    const narrowed = ApiClientCredential.rehydrate({
      id: 'k2', prefix: 'ak_y', status: ApiKeyStatus.Active, ownerUserId: 'u1',
      scope: PermissionSet.of([toFeatureKey('PAGES')]), writeAccess: false, expiresAt: null,
    });
    await repo.save(narrowed, 'hash2');
    expect(scoped.apiKey.upsert.mock.calls[1][0].create.scope).toEqual(['PAGES']);
  });
});
