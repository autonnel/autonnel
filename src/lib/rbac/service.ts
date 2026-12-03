import { cacheGetOrSet, withJitter } from '@/lib/adapters/cache';
import { getPermissionRepository } from './repository';
import {
  getPermissionAdminIds,
  getPermissionAdminIdsAsync,
  FEATURES,
  VIRTUAL_ADMIN_ROLE_NAME,
  allFeatureIds,
  grantsToFeatureIds,
  type FeatureId,
} from './config';
import {
  buildUserRolesCacheKey,
  buildUserFeaturesCacheKey,
  invalidateUserRolesCache,
  invalidateAllPermissionCaches,
  PERMISSION_CACHE_TTL,
} from './cache';
import { navVisibility } from '@/lib/dashboard/nav';

export { invalidateUserRolesCache, invalidateAllPermissionCaches };

export async function getUserRoles(userId: string): Promise<string[]> {
  return cacheGetOrSet(buildUserRolesCacheKey(userId), withJitter(PERMISSION_CACHE_TTL), async () => {
    const repo = getPermissionRepository();
    // isAdmin shortcuts the entire role/feature lookup; required for built-in admin.
    if (await repo.isUserAdmin(userId)) return [VIRTUAL_ADMIN_ROLE_NAME];
    return repo.getUserRoleNames(userId);
  });
}

async function loadFeaturesForRoleNames(roleNames: string[]): Promise<Set<FeatureId>> {
  const repo = getPermissionRepository();
  const featureSet = new Set<FeatureId>();

  for (const name of roleNames) {
    const role = await repo.getRoleByName(name);
    if (!role) continue;
    const features = await repo.listRoleFeatures(role.id);
    for (const feature of grantsToFeatureIds(features)) featureSet.add(feature);
  }
  return featureSet;
}

export async function getUserFeatures(userId: string): Promise<FeatureId[]> {
  return cacheGetOrSet(buildUserFeaturesCacheKey(userId), withJitter(PERMISSION_CACHE_TTL), async () => {
    const repo = getPermissionRepository();
    if (await repo.isUserAdmin(userId)) return allFeatureIds();

    const dbRoles = await repo.getUserRoleNames(userId);
    return Array.from(await loadFeaturesForRoleNames(dbRoles));
  });
}

// Takes a plain string so plugins can gate on the features they register.
export async function userHasFeature(userId: string, feature: FeatureId | (string & {})): Promise<boolean> {
  const features: readonly string[] = await getUserFeatures(userId);
  return features.includes(feature);
}

// Sync env-only; use canAccessPermissionsPageAsync whenever possible.
export function canAccessPermissionsPage(userId: string, providerId?: string): boolean {
  const allowedIds = getPermissionAdminIds();
  if (allowedIds.includes(userId)) return true;
  if (providerId && allowedIds.includes(providerId)) return true;
  return false;
}

export async function canAccessPermissionsPageAsync(
  userId: string,
  providerId?: string
): Promise<boolean> {
  if (await userHasFeature(userId, FEATURES.PERMISSIONS)) return true;
  const allowedIds = await getPermissionAdminIdsAsync();
  if (allowedIds.includes(userId)) return true;
  if (providerId && allowedIds.includes(providerId)) return true;
  return false;
}

export function deriveAccessibleNavIds(
  features: FeatureId[],
  userId: string,
  providerId?: string
): string[] {
  const visibility = navVisibility(new Set<string>(features));
  if (canAccessPermissionsPage(userId, providerId)) {
    visibility['settings.permissions'] = true;
    visibility.settings = true;
  }
  return Object.entries(visibility)
    .filter(([, visible]) => visible)
    .map(([id]) => id);
}

export async function getAccessibleNavIds(userId: string, providerId?: string): Promise<string[]> {
  const features = await getUserFeatures(userId);
  return deriveAccessibleNavIds(features, userId, providerId);
}

export async function getNavMenuForUser(userId: string, providerId?: string): Promise<string[]> {
  return getAccessibleNavIds(userId, providerId);
}
