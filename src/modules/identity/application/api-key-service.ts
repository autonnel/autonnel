import { ApiClientCredential, ApiKeyStatus } from '../domain/api-client-credential';
import type { PermissionSet } from '../domain/permission-set';
import { recordAudit } from '@/lib/audit/record';
import type { ApiKeyRepositoryPort, SecretGeneratorPort, DomainEventPublisherPort, ClockPort } from './ports/outbound';

export interface IssueApiKeyResult { id: string; prefix: string; plaintext: string; }
export interface ApiKeySummary {
  id: string;
  name: string | null;
  prefix: string;
  ownerUserId: string | null;
  writeAccess: boolean;
  isActive: boolean;
  expiresAt: Date | null;
  createdAt: Date | null;
}

// Who is asking: a key manager sees and may revoke every key in the tenant (offboarding);
// everyone else only sees and manages their own keys.
export interface ApiKeyActor {
  userId: string;
  canManageAll: boolean;
}

export class ApiKeyNotFoundError extends Error {
  constructor() {
    super('API key not found');
    this.name = 'ApiKeyNotFoundError';
  }
}

export class ApiKeyService {
  constructor(
    private readonly apiKeys: ApiKeyRepositoryPort,
    private readonly secrets: SecretGeneratorPort,
    private readonly events: DomainEventPublisherPort,
    private readonly clock: ClockPort,
  ) {}

  async list(actor: ApiKeyActor): Promise<ApiKeySummary[]> {
    const now = this.clock.now();
    const all = await this.apiKeys.listByTenant();
    // Revocation is a soft delete; revoked rows stay for auth lookups but must not surface as live keys.
    return all
      .filter((c) => c.status !== ApiKeyStatus.Revoked)
      .filter((c) => actor.canManageAll || c.isOwnedBy(actor.userId))
      .map((c) => ({
        id: c.id,
        name: c.name,
        prefix: c.prefix,
        ownerUserId: c.ownerUserId,
        writeAccess: c.writeAccess,
        isActive: c.isActive(now),
        expiresAt: c.expiresAt,
        createdAt: c.createdAt,
      }));
  }

  // scope null: the key acts with everything its owner has, now and after later role changes.
  async issue(input: {
    ownerUserId: string;
    name?: string | null;
    scope: PermissionSet | null;
    writeAccess: boolean;
    expiresAt?: Date | null;
  }): Promise<IssueApiKeyResult> {
    const plaintext = this.secrets.generatePlaintext();
    const keyHash = await this.secrets.hashSecret(plaintext);
    const prefix = plaintext.slice(0, 10);
    const credential = ApiClientCredential.rehydrate({
      id: crypto.randomUUID(), name: input.name ?? null, prefix, status: ApiKeyStatus.Active,
      ownerUserId: input.ownerUserId, scope: input.scope, writeAccess: input.writeAccess,
      expiresAt: input.expiresAt ?? null, createdAt: this.clock.now(),
    });
    await this.apiKeys.save(credential, keyHash);
    await this.events.publish({ type: 'ApiKeyIssued', payload: { apiKeyId: credential.id } });
    recordAudit({
      ...keyEntity(credential),
      action: 'api_key.created',
      summary: `Created API key ${keyLabel(credential)}`,
      changes: [
        { field: 'prefix', before: null, after: prefix },
        { field: 'ownerUserId', before: null, after: credential.ownerUserId },
        { field: 'writeAccess', before: null, after: credential.writeAccess },
        { field: 'scope', before: null, after: input.scope ? input.scope.toArray().map(String).sort().join(', ') : 'owner permissions' },
        { field: 'expiresAt', before: null, after: credential.expiresAt?.toISOString() ?? null },
      ],
    });
    return { id: credential.id, prefix, plaintext };
  }

  // Only the owner may change what their key can do.
  async setWriteAccess(actor: ApiKeyActor, apiKeyId: string, writeAccess: boolean): Promise<void> {
    const credential = await this.require(apiKeyId, (c) => c.isOwnedBy(actor.userId));
    const before = credential.writeAccess;
    credential.setWriteAccess(writeAccess);
    await this.apiKeys.save(credential, ''); // hash already persisted; field update only
    await this.events.publish({ type: 'ApiKeyUpdated', payload: { apiKeyId } });
    if (before !== credential.writeAccess) {
      recordAudit({
        ...keyEntity(credential),
        action: 'api_key.write_access_changed',
        summary: `${credential.writeAccess ? 'Allowed' : 'Removed'} writes for API key ${keyLabel(credential)}`,
        changes: [{ field: 'writeAccess', before, after: credential.writeAccess }],
      });
    }
  }

  async revoke(actor: ApiKeyActor, apiKeyId: string): Promise<void> {
    const credential = await this.require(apiKeyId, (c) => actor.canManageAll || c.isOwnedBy(actor.userId));
    credential.revoke();
    await this.apiKeys.save(credential, ''); // hash already persisted; status update only
    await this.events.publish({ type: 'ApiKeyRevoked', payload: { apiKeyId } });
    recordAudit({ ...keyEntity(credential), action: 'api_key.deleted', summary: `Deleted API key ${keyLabel(credential)}` });
  }

  // A key the actor may not touch is reported exactly like a missing one.
  private async require(apiKeyId: string, allowed: (c: ApiClientCredential) => boolean): Promise<ApiClientCredential> {
    const list = await this.apiKeys.listByTenant();
    const credential = list.find((c) => c.id === apiKeyId && c.status !== ApiKeyStatus.Revoked);
    if (!credential || !allowed(credential)) throw new ApiKeyNotFoundError();
    return credential;
  }
}

const keyLabel = (c: ApiClientCredential) => c.name || c.prefix;
const keyEntity = (c: ApiClientCredential) => ({ entityType: 'api_key', entityId: c.id, entityLabel: keyLabel(c) });
