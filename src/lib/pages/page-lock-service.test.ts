import { describe, it, expect, vi, beforeEach } from 'vitest';

const audit = vi.hoisted(() => ({ entries: [] as Array<Record<string, unknown>> }));
vi.mock('@/lib/audit/record', () => ({ recordAudit: (entry: Record<string, unknown>) => audit.entries.push(entry) }));
beforeEach(() => {
  audit.entries.length = 0;
});
import { lockPage, unlockPage, ENROLLED_AFTER_LOCK_MESSAGE } from './page-lock-service';
import { enrollTotp, TotpError } from '@/lib/auth/user-totp';
import { totpCode } from '@/lib/auth/totp';

const SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

async function setup(opts: { lockedAt?: Date | null; enrolledAt?: Date | null }) {
  let page: { id: string; lockedAt: Date | null; lockedById: string | null } | null = {
    id: 'p1',
    lockedAt: opts.lockedAt ?? null,
    lockedById: opts.lockedAt ? 'u0' : null,
  };
  let totp: { userId: string; secretEnc: string; enrolledAt: Date } | null = null;
  const db = {
    page: {
      findFirst: vi.fn(async () => page),
      updateMany: vi.fn(async ({ data }: { data: { lockedAt: Date | null; lockedById: string | null } }) => {
        page = { ...page!, ...data };
        return { count: 1 };
      }),
    },
    userTotp: {
      findUnique: vi.fn(async () => totp),
      create: vi.fn(async ({ data }: { data: { userId: string; secretEnc: string } }) => {
        totp = { ...data, enrolledAt: opts.enrolledAt ?? new Date('2026-11-01T00:00:00Z') };
        return totp;
      }),
    },
    get page_() { return page; },
  };
  if (opts.enrolledAt !== null) await enrollTotp(db as never, 'u1', SECRET, totpCode(SECRET, Date.now()));
  audit.entries.length = 0;
  return db;
}

describe('lockPage', () => {
  it('requires an enrolled authenticator', async () => {
    const db = await setup({ enrolledAt: null });
    const err = await lockPage(db as never, 'p1', 'u1').catch((e) => e);
    expect(err).toBeInstanceOf(TotpError);
    expect(err.code).toBe('NOT_ENROLLED');
  });

  it('locks and records who locked it', async () => {
    const db = await setup({});
    await lockPage(db as never, 'p1', 'u1');
    expect(db.page_?.lockedAt).toBeInstanceOf(Date);
    expect(db.page_?.lockedById).toBe('u1');
  });

  it('keeps the original lockedAt when locked again', async () => {
    const first = new Date('2026-11-20T00:00:00Z');
    const db = await setup({ lockedAt: first });
    const out = await lockPage(db as never, 'p1', 'u1');
    expect(out.lockedAt).toBe(first);
    expect(db.page.updateMany).not.toHaveBeenCalled();
  });
});

describe('unlockPage', () => {
  it('unlocks with a valid code from an authenticator enrolled before the lock', async () => {
    const db = await setup({ lockedAt: new Date('2026-11-20T00:00:00Z'), enrolledAt: new Date('2026-11-01T00:00:00Z') });
    await unlockPage(db as never, 'p1', 'u1', totpCode(SECRET, Date.now()));
    expect(db.page_?.lockedAt).toBeNull();
    expect(db.page_?.lockedById).toBeNull();
  });

  it('refuses an authenticator enrolled after the lock', async () => {
    const db = await setup({ lockedAt: new Date('2026-11-20T00:00:00Z'), enrolledAt: new Date('2026-11-25T00:00:00Z') });
    const err = await unlockPage(db as never, 'p1', 'u1', totpCode(SECRET, Date.now())).catch((e) => e);
    expect(err.code).toBe('ENROLLED_AFTER_LOCK');
    expect(err.message).toBe(ENROLLED_AFTER_LOCK_MESSAGE);
    expect(db.page.updateMany).not.toHaveBeenCalled();
  });

  it('refuses a wrong code', async () => {
    const db = await setup({ lockedAt: new Date('2026-11-20T00:00:00Z') });
    const err = await unlockPage(db as never, 'p1', 'u1', '000000').catch((e) => e);
    expect(err.code).toBe('INVALID_CODE');
  });

  it('is a no-op on an unlocked page', async () => {
    const db = await setup({});
    await unlockPage(db as never, 'p1', 'u1', '000000');
    expect(db.page.updateMany).not.toHaveBeenCalled();
  });
});

describe('lock audit entries', () => {
  it('page.locked once, not again for an already locked page', async () => {
    const db = await setup({});
    await lockPage(db as never, 'p1', 'u1');
    await lockPage(db as never, 'p1', 'u1');
    expect(audit.entries).toEqual([
      expect.objectContaining({
        action: 'page.locked',
        entityType: 'page',
        entityId: 'p1',
        changes: [{ field: 'locked', before: false, after: true }],
        context: { pageIds: ['p1'] },
      }),
    ]);
  });

  it('page.unlocked after a valid code, nothing after a refused one', async () => {
    const db = await setup({ lockedAt: new Date('2026-11-20T00:00:00Z') });
    await unlockPage(db as never, 'p1', 'u1', '000000').catch(() => undefined);
    expect(audit.entries).toEqual([]);
    await unlockPage(db as never, 'p1', 'u1', totpCode(SECRET, Date.now()));
    expect(audit.entries).toEqual([
      expect.objectContaining({ action: 'page.unlocked', entityId: 'p1', changes: [{ field: 'locked', before: true, after: false }] }),
    ]);
  });
});
