import { ApiClientCredential, ApiKeyStatus } from '../../domain/api-client-credential';
import { PermissionSet } from '../../domain/permission-set';
import { isFeatureKey, type FeatureKey } from '../../domain/feature-key';
import type { ApiKeyRepositoryPort } from '../../application/ports/outbound';

interface ApiKeyRow {
  id: string; tenantId: string; userId: string | null; name: string | null; prefix: string; status: string;
  scope: string[]; writeAccess: boolean; expiresAt: Date | null; createdAt: Date | null;
}

type RawClient = { apiKey: { findFirst: Function } };
type ScopedClient = { apiKey: { findMany: Function; upsert: Function } };

// Stored in api_keys.scope when the key has no ceiling and simply acts as its owner.
export const OWNER_SCOPE = '*';

// findByHashGlobal uses the RAW (un-scoped) client: a Bearer key is resolved before any tenant context exists.
export class PrismaApiKeyRepository implements ApiKeyRepositoryPort {
  constructor(private readonly raw: RawClient, private readonly scoped: ScopedClient) {}

  async findByHashGlobal(keyHash: string): Promise<{ credential: ApiClientCredential; tenantId: string } | null> {
    const row = (await this.raw.apiKey.findFirst({ where: { keyHash } })) as ApiKeyRow | null;
    if (!row) return null;
    return { credential: toApiKeyAggregate(row), tenantId: row.tenantId };
  }

  async listByTenant(): Promise<ApiClientCredential[]> {
    const rows = (await this.scoped.apiKey.findMany({ orderBy: { createdAt: 'desc' } })) as ApiKeyRow[];
    return rows.map(toApiKeyAggregate);
  }

  async save(credential: ApiClientCredential, keyHash: string): Promise<void> {
    const s = credential.snapshot();
    await this.scoped.apiKey.upsert({
      where: { id: s.id },
      create: {
        id: s.id, userId: s.ownerUserId, name: s.name, prefix: s.prefix, keyHash, status: s.status,
        scope: s.scope ? s.scope.toArray().map(String) : [OWNER_SCOPE], writeAccess: s.writeAccess, expiresAt: s.expiresAt,
      } as never,
      update: { status: s.status, writeAccess: s.writeAccess, expiresAt: s.expiresAt } as never,
    });
  }
}

function toApiKeyAggregate(row: ApiKeyRow): ApiClientCredential {
  const scope = row.scope.includes(OWNER_SCOPE)
    ? null
    : PermissionSet.of(row.scope.filter(isFeatureKey) as FeatureKey[]);
  return ApiClientCredential.rehydrate({
    id: row.id, name: row.name ?? null, prefix: row.prefix, ownerUserId: row.userId ?? null,
    status: row.status === 'revoked' ? ApiKeyStatus.Revoked : ApiKeyStatus.Active,
    scope, writeAccess: row.writeAccess, expiresAt: row.expiresAt,
    createdAt: row.createdAt ?? null,
  });
}
