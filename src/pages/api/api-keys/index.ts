import type { APIContext } from 'astro';
import { defineRoute, ApiError } from '@/lib/api/define-route';
import { makeIdentity } from '@/composition/make-identity';
import { isFeatureKey, toFeatureKey } from '@/modules/identity/domain/feature-key';
import { PermissionSet } from '@/modules/identity/domain/permission-set';
import { currentApiKeyActor, ApiKeyActorError, toApiKeyDtos } from '@/lib/dashboard/api-keys';
import { ApiKeyNotFoundError } from '@/modules/identity/application/api-key-service';
import { resolveIdentityDeps } from '@/composition/identity-deps';

function currentActor() {
  try {
    return currentApiKeyActor();
  } catch (err) {
    if (err instanceof ApiKeyActorError) throw new ApiError(401, err.message);
    throw err;
  }
}

function rethrowNotFound(err: unknown): never {
  if (err instanceof ApiKeyNotFoundError) throw new ApiError(404, err.message);
  throw err;
}

export const GET = defineRoute('GET /api/api-keys', { feature: 'API_KEYS' }, async ({ locals, request }) => {
  const actor = currentActor();
  const identity = makeIdentity(resolveIdentityDeps({ locals, request } as APIContext));
  const rows = await identity.apiKeys.list(actor);
  return { apiKeys: await toApiKeyDtos(rows, actor.userId) };
});

export const POST = defineRoute('POST /api/api-keys', { feature: 'API_KEYS', status: 201 }, async ({ input, locals, request }) => {
  // A key acts as its creator with the creator's CURRENT permissions. Explicit grants only narrow
  // that further and may never name something the creator does not hold.
  const actor = currentActor();
  const explicitGrants = Array.isArray(input?.grants) ? input!.grants.filter(isFeatureKey).map(toFeatureKey) : null;
  let scope: PermissionSet | null = null;
  if (explicitGrants) {
    scope = PermissionSet.of(explicitGrants).intersect(actor.permissions);
    if (scope.toArray().length !== new Set(explicitGrants).size) {
      throw new ApiError(403, 'Requested grants exceed your own permissions');
    }
  }
  const expiresAt = input?.expiresAt ? new Date(input.expiresAt) : null;
  const name = typeof input?.name === 'string' && input.name.trim().length > 0 ? input.name.trim() : null;
  const identity = makeIdentity(resolveIdentityDeps({ locals, request } as APIContext));
  // Plaintext is returned exactly once; only the hash is ever persisted.
  const issued = await identity.apiKeys.issue({
    ownerUserId: actor.userId, name, scope, writeAccess: input?.writeAccess === true, expiresAt,
  });
  return { key: issued.plaintext };
});

export const PATCH = defineRoute('PATCH /api/api-keys', { feature: 'API_KEYS' }, async ({ input, locals, request }) => {
  if (!input?.id) throw new ApiError(400, 'Missing key id');
  const actor = currentActor();
  const identity = makeIdentity(resolveIdentityDeps({ locals, request } as APIContext));
  await identity.apiKeys.setWriteAccess(actor, input.id, input.writeAccess === true).catch(rethrowNotFound);
  return { ok: true } as const;
});

export const DELETE = defineRoute('DELETE /api/api-keys', { feature: 'API_KEYS' }, async ({ query, locals, request }) => {
  const id = query.get('id');
  if (!id) throw new ApiError(400, 'Missing key id');
  const actor = currentActor();
  const identity = makeIdentity(resolveIdentityDeps({ locals, request } as APIContext));
  await identity.apiKeys.revoke(actor, id).catch(rethrowNotFound);
  return { ok: true } as const;
});
