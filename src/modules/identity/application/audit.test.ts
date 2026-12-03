import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AuditEntryInput } from '@/lib/audit/types';

const h = vi.hoisted(() => ({ entries: [] as AuditEntryInput[] }));
vi.mock('@/lib/audit/record', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audit/record')>()),
  recordAudit: (entry: AuditEntryInput) => h.entries.push(entry),
}));

import { ApiKeyService } from './api-key-service';
import { RoleDashboardService } from './role-dashboard-service';
import { InvitationService } from './invitation-service';
import { MembershipDashboardService } from './membership-dashboard-service';
import { ChangePasswordService } from './change-password-service';
import { RolePolicy } from '../domain/role-policy';
import { TenantMembership, MembershipStatus } from '../domain/tenant-membership';
import { toFeatureKey } from '../domain/feature-key';
import { toTenantId } from '../../shared-kernel/tenant-id';

beforeEach(() => {
  h.entries.length = 0;
});

function apiKeys() {
  const saved: any[] = [];
  const repo = {
    listByTenant: vi.fn(async () => saved),
    save: vi.fn(async (c: any) => {
      if (!saved.includes(c)) saved.push(c);
    }),
  };
  const secrets = { generatePlaintext: () => 'ak_live.SECRETVALUE', hashSecret: async () => 'HASH', constantTimeEquals: vi.fn() };
  const svc = new ApiKeyService(repo as any, secrets as any, { publish: vi.fn() } as any, { now: () => new Date('2026-01-01') } as any);
  return { svc, repo };
}

describe('API key entries', () => {
  it('api_key.created and api_key.deleted, never the plaintext or hash', async () => {
    const { svc } = apiKeys();
    const issued = await svc.issue({ ownerUserId: 'u1', name: 'CI bot', scope: null, writeAccess: true });
    await svc.revoke({ userId: 'u1', canManageAll: false }, issued.id);
    expect(h.entries.map((e) => [e.action, e.entityType, e.entityId, e.entityLabel])).toEqual([
      ['api_key.created', 'api_key', issued.id, 'CI bot'],
      ['api_key.deleted', 'api_key', issued.id, 'CI bot'],
    ]);
    expect(h.entries[0].changes).toEqual(expect.arrayContaining([
      { field: 'prefix', before: null, after: issued.prefix },
      { field: 'writeAccess', before: null, after: true },
      { field: 'ownerUserId', before: null, after: 'u1' },
    ]));
    expect(JSON.stringify(h.entries)).not.toMatch(/SECRETVALUE|HASH/);
  });

  it('api_key.write_access_changed, and nothing for a key the actor may not touch', async () => {
    const { svc } = apiKeys();
    const issued = await svc.issue({ ownerUserId: 'u1', scope: null, writeAccess: false });
    h.entries.length = 0;
    await svc.setWriteAccess({ userId: 'u1', canManageAll: false }, issued.id, true);
    await expect(svc.revoke({ userId: 'u2', canManageAll: false }, issued.id)).rejects.toThrow();
    expect(h.entries).toEqual([
      expect.objectContaining({ action: 'api_key.write_access_changed', changes: [{ field: 'writeAccess', before: false, after: true }] }),
    ]);
  });
});

function roles() {
  const store = new Map<string, RolePolicy>([
    ['r1', RolePolicy.create({ id: 'r1', name: 'Editor', isSystem: false, grants: [toFeatureKey('ORDERS'), toFeatureKey('PAGES')] })],
  ]);
  const repo = {
    listByTenant: async () => [...store.values()],
    findById: async (id: string) => store.get(id) ?? null,
    save: vi.fn(async (r: RolePolicy) => {
      store.set(r.id, r);
    }),
    delete: vi.fn(async (id: string) => {
      store.delete(id);
    }),
  };
  const catalog = { allKeys: () => new Set(['ORDERS', 'PAGES', 'PAYMENT', 'FUNNELS'].map((k) => String(toFeatureKey(k)))) };
  return { svc: new RoleDashboardService(repo as any, catalog as any, { publish: vi.fn() } as any), repo };
}

describe('role entries', () => {
  it('role.grants_changed shows added and removed grants', async () => {
    const { svc } = roles();
    await svc.setRoleFeatures('r1', ['PAGES', 'PAYMENT', 'FUNNELS'].map((k) => String(toFeatureKey(k))));
    expect(h.entries).toHaveLength(1);
    const entry = h.entries[0];
    expect(entry).toMatchObject({ action: 'role.grants_changed', entityType: 'role', entityId: 'r1', entityLabel: 'Editor' });
    const pay = String(toFeatureKey('PAYMENT'));
    const fun = String(toFeatureKey('FUNNELS'));
    const ord = String(toFeatureKey('ORDERS'));
    expect(entry.changes).toEqual(expect.arrayContaining([
      { field: `grants.${pay}`, before: false, after: true },
      { field: `grants.${fun}`, before: false, after: true },
      { field: `grants.${ord}`, before: true, after: false },
    ]));
    expect(entry.changes).toHaveLength(3);
    expect(entry.summary).toContain(`added ${[fun, pay].sort().join(', ')}`);
    expect(entry.summary).toContain(`removed ${ord}`);
  });

  it('role.created, role.updated, role.deleted; nothing when grants are unchanged or the role is missing', async () => {
    const { svc } = roles();
    const created = await svc.createRole({ name: 'Support' });
    await svc.updateRole(created.id, { name: 'Support team' });
    await svc.updateRoleGrants('r1', ['ORDERS', 'PAGES'].map((k) => String(toFeatureKey(k))));
    await svc.deleteRole(created.id);
    await expect(svc.deleteRole('missing')).rejects.toThrow();
    expect(h.entries.map((e) => e.action)).toEqual(['role.created', 'role.updated', 'role.deleted']);
    expect(h.entries[1].changes).toEqual([{ field: 'name', before: 'Support', after: 'Support team' }]);
    expect(h.entries[2].entityLabel).toBe('Support team');
  });
});

describe('invitation, membership and password entries', () => {
  it('invitation.created and invitation.revoked without the token', async () => {
    const invitations = { save: vi.fn(), revokeById: vi.fn(async () => true), listByTenant: vi.fn(async () => [{ id: 'i1', email: 'new@shop.com' }]) };
    const svc = new InvitationService(
      invitations as any,
      {} as any,
      { generatePlaintext: () => 'PLAINTOKEN', hashSecret: async () => 'TOKENHASH' } as any,
      { publish: vi.fn() } as any,
      { sendAccountEmail: vi.fn() } as any,
      { now: () => new Date('2026-01-01') } as any,
    );
    const { id } = await svc.create({ email: 'new@shop.com', invitedRoleIds: ['r1'] });
    await svc.revoke('i1');
    expect(h.entries.map((e) => [e.action, e.entityType, e.entityLabel])).toEqual([
      ['invitation.created', 'invitation', 'new@shop.com'],
      ['invitation.revoked', 'invitation', 'new@shop.com'],
    ]);
    expect(h.entries[0].entityId).toBe(id);
    expect(JSON.stringify(h.entries)).not.toMatch(/PLAINTOKEN|TOKENHASH/);
  });

  it('membership.suspended', async () => {
    const m = TenantMembership.rehydrate({ id: 'm1', userId: 'u2', roleIds: [], status: MembershipStatus.Active });
    const repo = { findByUserAndTenant: vi.fn().mockResolvedValue(m), countActiveOwners: vi.fn().mockResolvedValue(2), save: vi.fn() };
    await new MembershipDashboardService(repo as any, { publish: vi.fn() } as any).suspend({ userId: 'u2', tenantId: toTenantId('default'), targetIsOwner: false });
    expect(h.entries).toEqual([expect.objectContaining({ action: 'membership.suspended', entityType: 'user', entityId: 'u2' })]);
  });

  it('user.password_changed without any password data', async () => {
    const user = { id: 'u1', credentialHash: 'old', changeCredential: vi.fn() };
    const svc = new ChangePasswordService(
      { findById: async () => user, save: vi.fn() } as any,
      { verify: async () => true, hash: async () => 'NEWHASH' } as any,
      { findById: async () => ({ id: 's1', userId: 'u1' }), revokeOthersForUser: async () => 2 } as any,
      { verify: async () => ({ sessionId: 's1' }) } as any,
      { publish: vi.fn() } as any,
    );
    await svc.change({ currentSessionToken: 't', currentPassword: 'Old-pass-123!', newPassword: 'New-pass-456!xyz' });
    expect(h.entries).toEqual([expect.objectContaining({ action: 'user.password_changed', entityType: 'user', entityId: 'u1' })]);
    expect(JSON.stringify(h.entries)).not.toMatch(/pass-|NEWHASH/);
  });
});

describe('registration entries', () => {
  it('invitation.accepted on accept, user.registered for the first admin, user.admin_provisioned from the CLI', async () => {
    const { RegistrationFlowService } = await import('./registration-flow-service');
    const { DashboardProvisioningService } = await import('./dashboard-provisioning-service');
    const { Invitation, InvitationStatus } = await import('../domain/invitation');
    const invitation = Invitation.rehydrate({ id: 'i1', email: 'a@b.com', invitedRoleIds: ['r1'], status: InvitationStatus.Pending, expiresAt: new Date('2030-01-01') });
    const invitations = new InvitationService(
      { findByToken: async () => ({ invitation }), save: vi.fn() } as any,
      {} as any,
      { hashSecret: async () => 'H' } as any,
      { publish: vi.fn() } as any,
      {} as any,
      { now: () => new Date('2026-01-01') } as any,
    );
    await invitations.accept({ plaintextToken: 't', acceptingUserId: 'u5', acceptingEmail: 'a@b.com' });

    const registration = { register: vi.fn().mockResolvedValue({ userId: 'u1', created: true }), precheckCredentials: vi.fn() };
    const memberships = { listByTenant: vi.fn().mockResolvedValue([]), findByUserAndTenant: vi.fn().mockResolvedValue(null), save: vi.fn() };
    const rolesRepo = { listByTenant: vi.fn().mockResolvedValue([]), save: vi.fn() };
    const flow = new RegistrationFlowService(
      registration as any, invitations as any, memberships as any, rolesRepo as any,
      { create: vi.fn() } as any, { sign: async () => 'tok' } as any, { allKeys: () => new Set<string>() } as any,
      { now: () => new Date('2026-01-01') } as any,
    );
    await flow.register({ email: 'owner@shop.com', password: 'longenough' });
    await new DashboardProvisioningService(registration as any, memberships as any, rolesRepo as any, { allKeys: () => new Set<string>() } as any)
      .provisionAdmin({ email: 'ops@shop.com', password: 'longenough' });

    expect(h.entries.map((e) => [e.action, e.entityType, e.entityLabel])).toEqual([
      ['invitation.accepted', 'invitation', 'a@b.com'],
      ['user.registered', 'user', 'owner@shop.com'],
      ['user.admin_provisioned', 'user', 'ops@shop.com'],
    ]);
    expect(JSON.stringify(h.entries)).not.toContain('longenough');
  });
});

describe('CLI password reset', () => {
  it('user.password_reset without password data', async () => {
    const { DashboardPasswordResetService } = await import('./dashboard-password-reset-service');
    const user = { id: 'u3', changeCredential: vi.fn() };
    await new DashboardPasswordResetService(
      { findByEmailGlobal: async () => user, save: vi.fn() } as any,
      { hash: async () => 'NEWHASH' } as any,
      { revokeOthersForUser: async () => 1 } as any,
    ).reset({ email: 'ops@shop.com', newPassword: 'Brand-new-pass-1' });
    expect(h.entries).toEqual([expect.objectContaining({ action: 'user.password_reset', entityId: 'u3', entityLabel: 'ops@shop.com' })]);
    expect(JSON.stringify(h.entries)).not.toMatch(/Brand-new|NEWHASH/);
  });
});
