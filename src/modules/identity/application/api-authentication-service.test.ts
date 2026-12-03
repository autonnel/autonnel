import { describe, it, expect, vi } from 'vitest';
import { ApiAuthenticationService } from './api-authentication-service';
import { ApiClientCredential, ApiKeyStatus } from '../domain/api-client-credential';
import { PermissionSet } from '../domain/permission-set';
import { toFeatureKey } from '../domain/feature-key';
import { TenantMembership } from '../domain/tenant-membership';
import { RolePolicy } from '../domain/role-policy';
import { UserStatus } from '../domain/user-account';
import { toTenantId } from '../../shared-kernel/tenant-id';
import { getCurrentTenantId } from '../infra/als-tenant-context';

const ORDERS = toFeatureKey('ORDERS');
const PAGES = toFeatureKey('PAGES');

interface Setup {
  status?: ApiKeyStatus;
  ownerUserId?: string | null;
  scope?: PermissionSet | null;
  userStatus?: UserStatus | null;
  membership?: 'active' | 'suspended' | 'none';
  roleGrants?: string[];
}

function build(o: Setup = {}) {
  const credential = ApiClientCredential.rehydrate({
    id: 'k1', prefix: 'ak_abc', status: o.status ?? ApiKeyStatus.Active,
    ownerUserId: o.ownerUserId === undefined ? 'u1' : o.ownerUserId,
    scope: o.scope === undefined ? null : o.scope, writeAccess: true, expiresAt: null,
  });
  const membership = TenantMembership.create({ id: 'm1', userId: 'u1', roleIds: ['r1'] });
  if (o.membership === 'suspended') membership.suspend();
  const role = RolePolicy.create({ id: 'r1', name: 'Ops', isSystem: false, grants: (o.roleGrants ?? ['ORDERS', 'PAGES']).map(toFeatureKey) });
  const seenTenants: string[] = [];
  const d = {
    repo: { findByHashGlobal: vi.fn().mockResolvedValue({ credential, tenantId: toTenantId('t1') }), listByTenant: vi.fn(), save: vi.fn() },
    secrets: { generatePlaintext: vi.fn(), hashSecret: vi.fn().mockResolvedValue('HASH'), constantTimeEquals: vi.fn() },
    clock: { now: () => new Date('2026-06-04T00:00:00Z') },
    users: {
      findById: vi.fn().mockResolvedValue(o.userStatus === null ? null : { id: 'u1', status: o.userStatus ?? UserStatus.Active }),
    },
    memberships: {
      findByUserAndTenant: vi.fn(async () => {
        seenTenants.push(getCurrentTenantId());
        return o.membership === 'none' ? null : membership;
      }),
    },
    roles: { listByTenant: vi.fn(async () => [role]) },
  };
  const svc = new ApiAuthenticationService(d.repo as any, d.secrets as any, d.clock as any, d.users as any, d.memberships as any, d.roles as any);
  return { svc, d, seenTenants };
}

describe('ApiAuthenticationService', () => {
  it('resolves a key to its owner with the owner current permissions, inside the key tenant', async () => {
    const { svc, d, seenTenants } = build();
    const p = await svc.authenticate('Bearer ak_abc.secret');
    expect(p?.kind).toBe('apiClient');
    expect(p?.userId).toBe('u1');
    expect(p?.tenantId).toBe('t1');
    expect(p?.writeAccess).toBe(true);
    expect(p?.permissions.toArray().sort()).toEqual([ORDERS, PAGES].sort());
    expect(d.secrets.hashSecret).toHaveBeenCalledWith('ak_abc.secret');
    expect(seenTenants).toEqual(['t1']);
  });

  it('follows role changes: a permission the owner lost is gone from the key', async () => {
    const { svc } = build({ roleGrants: ['ORDERS'] });
    const p = await svc.authenticate('Bearer ak_abc.secret');
    expect(p?.permissions.toArray()).toEqual([ORDERS]);
  });

  it('a key ceiling narrows the owner permissions', async () => {
    const { svc } = build({ scope: PermissionSet.of([PAGES, toFeatureKey('SETTINGS_USERS')]) });
    const p = await svc.authenticate('Bearer ak_abc.secret');
    expect(p?.permissions.toArray()).toEqual([PAGES]);
  });

  it('a suspended owner leaves the key with no permissions', async () => {
    const { svc } = build({ membership: 'suspended' });
    const p = await svc.authenticate('Bearer ak_abc.secret');
    expect(p?.permissions.toArray()).toEqual([]);
  });

  it.each<[string, Setup]>([
    ['no owner', { ownerUserId: null }],
    ['revoked', { status: ApiKeyStatus.Revoked }],
    ['owner deactivated', { userStatus: UserStatus.Deactivated }],
    ['owner deleted', { userStatus: null }],
    ['owner no longer a member', { membership: 'none' }],
  ])('rejects the key when %s', async (_label, setup) => {
    const { svc } = build(setup);
    expect(await svc.authenticate('Bearer ak_abc.secret')).toBeNull();
  });

  it('returns null for a missing/garbage Authorization header', async () => {
    const { svc } = build();
    expect(await svc.authenticate(null)).toBeNull();
    expect(await svc.authenticate('Basic xyz')).toBeNull();
  });
});
