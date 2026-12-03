import { describe, it, expect } from 'vitest';
import { ApiClientCredential, ApiKeyStatus } from './api-client-credential';
import { PermissionSet } from './permission-set';
import { toFeatureKey } from './feature-key';

const ORDERS = toFeatureKey('ORDERS');
const PAGES = toFeatureKey('PAGES');
const owner = PermissionSet.of([ORDERS, PAGES]);

function key(overrides: Partial<Parameters<typeof ApiClientCredential.rehydrate>[0]> = {}) {
  return ApiClientCredential.rehydrate({
    id: 'k1', prefix: 'ak_abc', status: ApiKeyStatus.Active, ownerUserId: 'u1',
    scope: null, writeAccess: true, expiresAt: null, ...overrides,
  });
}

describe('ApiClientCredential', () => {
  it('without a ceiling the key acts with exactly the owner permissions', () => {
    expect(key().effectivePermissions(new Date(), owner).toArray().sort()).toEqual([ORDERS, PAGES].sort());
  });

  it('a ceiling narrows the owner permissions and never widens them', () => {
    const k = key({ scope: PermissionSet.of([ORDERS, toFeatureKey('SETTINGS_USERS')]) });
    expect(k.effectivePermissions(new Date(), owner).toArray()).toEqual([ORDERS]);
  });

  it('a key without an owner has no permissions', () => {
    expect(key({ ownerUserId: null }).effectivePermissions(new Date(), owner).toArray()).toEqual([]);
  });

  it('revoked/expired key yields an empty PermissionSet immediately', () => {
    expect(key({ status: ApiKeyStatus.Revoked }).effectivePermissions(new Date(), owner).toArray()).toEqual([]);
    const expired = key({ expiresAt: new Date('2000-01-01T00:00:00Z') });
    expect(expired.effectivePermissions(new Date(), owner).toArray()).toEqual([]);
  });

  it('isOwnedBy matches only the recorded owner', () => {
    expect(key().isOwnedBy('u1')).toBe(true);
    expect(key().isOwnedBy('u2')).toBe(false);
    expect(key({ ownerUserId: null }).isOwnedBy('u1')).toBe(false);
  });
});
