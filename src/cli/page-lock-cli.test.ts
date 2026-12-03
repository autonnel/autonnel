import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/audit/record', () => ({ recordAudit: vi.fn() }));
import { resetTotp, unlockPages, parseUnlockArgs, parseResetArgs } from './page-lock-cli';

describe('totp:reset', () => {
  it('requires --email', () => {
    expect(parseResetArgs([])).toBeNull();
    expect(parseResetArgs(['--email', 'a@b.com'])).toEqual({ email: 'a@b.com' });
  });

  it('removes the authenticator of that user', async () => {
    const del = vi.fn(async () => ({ count: 1 }));
    const db = { user: { findUnique: vi.fn(async () => ({ id: 'u1' })) }, userTotp: { deleteMany: del }, membership: { findMany: async () => [] } };
    expect(await resetTotp(db as never, 'a@b.com')).toBe('Removed authenticator for a@b.com');
    expect(del).toHaveBeenCalledWith({ where: { userId: 'u1' } });
  });

  it('reports a user without an authenticator', async () => {
    const db = { user: { findUnique: async () => ({ id: 'u1' }) }, userTotp: { deleteMany: async () => ({ count: 0 }) } };
    expect(await resetTotp(db as never, 'a@b.com')).toBe('No authenticator for a@b.com');
  });

  it('reports an unknown email', async () => {
    const db = { user: { findUnique: async () => null }, userTotp: { deleteMany: vi.fn() } };
    expect(await resetTotp(db as never, 'x@b.com')).toBe('No user with email x@b.com');
  });
});

describe('pages:unlock', () => {
  it('takes exactly one of --page and --all', () => {
    expect(parseUnlockArgs([])).toBeNull();
    expect(parseUnlockArgs(['--page', 'p1', '--all'])).toBeNull();
    expect(parseUnlockArgs(['--page', 'p1'])).toEqual({ pageId: 'p1' });
    expect(parseUnlockArgs(['--all'])).toEqual({ all: true });
  });

  it('clears locks for one page or all pages', async () => {
    const updateMany = vi.fn(async () => ({ count: 3 }));
    const findMany = vi.fn(async () => [{ id: 'p1', tenantId: 't1', name: 'LP' }]);
    const db = { page: { findMany, updateMany } };
    expect(await unlockPages(db as never, { all: true })).toBe('Unlocked 3 page(s)');
    expect(findMany).toHaveBeenCalledWith({ where: { lockedAt: { not: null } }, select: { id: true, tenantId: true, name: true } });
    expect(updateMany).toHaveBeenCalledWith({ where: { id: { in: ['p1'] }, lockedAt: { not: null } }, data: { lockedAt: null, lockedById: null } });
    await unlockPages(db as never, { pageId: 'p1' });
    expect(findMany).toHaveBeenLastCalledWith({ where: { id: 'p1', lockedAt: { not: null } }, select: { id: true, tenantId: true, name: true } });
  });

  it('reports nothing to unlock without writing', async () => {
    const updateMany = vi.fn();
    expect(await unlockPages({ page: { findMany: async () => [], updateMany } } as never, { pageId: 'p9' })).toBe('Unlocked 0 page(s)');
    expect(updateMany).not.toHaveBeenCalled();
  });
});
