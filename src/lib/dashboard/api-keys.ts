import { getBasePrisma } from '@/lib/db';
import { getPrincipal } from '@/modules/identity/published/principal';
import { toFeatureKey } from '@/modules/identity/domain/feature-key';
import type { PermissionSet } from '@/modules/identity/domain/permission-set';
import type { ApiKeyActor, ApiKeySummary } from '@/modules/identity/application/api-key-service';
import type { ApiKeyDto } from '@/contracts/identity';

export class ApiKeyActorError extends Error {}

// Keys are only managed from an interactive session; a key can never mint or manage keys.
export function currentApiKeyActor(): ApiKeyActor & { permissions: PermissionSet } {
  const principal = getPrincipal();
  if (!principal || principal.kind !== 'user') throw new ApiKeyActorError('Unauthorized');
  return {
    userId: principal.userId,
    canManageAll: principal.permissions.has(toFeatureKey('SETTINGS_USERS')),
    permissions: principal.permissions,
  };
}

function maskKey(prefix: string): string {
  if (!prefix) return '';
  if (prefix.length <= 10) return prefix;
  return `${prefix.slice(0, 6)}…${prefix.slice(-4)}`;
}

async function ownerLabels(ownerIds: string[]): Promise<Map<string, string>> {
  if (ownerIds.length === 0) return new Map();
  const users = (await getBasePrisma().user.findMany({
    where: { id: { in: ownerIds } },
    select: { id: true, name: true, email: true },
  })) as Array<{ id: string; name: string | null; email: string }>;
  return new Map(users.map((u) => [u.id, u.name?.trim() || u.email]));
}

export async function toApiKeyDtos(rows: ApiKeySummary[], viewerUserId: string): Promise<ApiKeyDto[]> {
  const labels = await ownerLabels([...new Set(rows.map((k) => k.ownerUserId).filter((id): id is string => !!id))]);
  return rows.map((k) => ({
    id: k.id,
    name: k.name ?? 'Default',
    key: maskKey(k.prefix),
    owner: k.ownerUserId ? (labels.get(k.ownerUserId) ?? null) : null,
    mine: k.ownerUserId === viewerUserId,
    writeAccess: k.writeAccess,
    isActive: k.isActive,
    expiresAt: k.expiresAt ? k.expiresAt.toISOString() : null,
    createdAt: (k.createdAt ?? new Date()).toISOString(),
  }));
}

