import { describe, it, expect, vi } from 'vitest';

// Audit rows are covered by the *.audit tests; here they would only hit the dummy test database.
vi.mock('@/lib/audit/record', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audit/record')>()),
  recordAudit: () => undefined,
}));
import { enrollTotp, replaceTotp, verifyUserTotp, getTotpStatus, TotpError } from './user-totp';
import { totpCode } from './totp';

const SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

function makeDb(row: { userId: string; secretEnc: string; enrolledAt: Date } | null = null) {
  let stored = row;
  return {
    get stored() { return stored; },
    userTotp: {
      findUnique: vi.fn(async () => stored),
      create: vi.fn(async ({ data }: { data: { userId: string; secretEnc: string; enrolledAt?: Date } }) => {
        stored = { userId: data.userId, secretEnc: data.secretEnc, enrolledAt: new Date('2026-12-01T00:00:00Z') };
        return stored;
      }),
      update: vi.fn(async ({ data }: { data: { secretEnc: string } }) => {
        stored = { ...stored!, ...data };
        return stored;
      }),
    },
  };
}

describe('enrollTotp', () => {
  it('stores the secret encrypted after a valid code', async () => {
    const db = makeDb();
    await enrollTotp(db as never, 'u1', SECRET, totpCode(SECRET, Date.now()));
    expect(db.stored?.secretEnc).toBeTruthy();
    expect(db.stored?.secretEnc).not.toBe(SECRET);
    expect((await verifyUserTotp(db as never, 'u1', totpCode(SECRET, Date.now()))).ok).toBe(true);
  });

  it('stamps enrolledAt with the app clock, the same clock lockedAt uses', async () => {
    const db = makeDb();
    const before = Date.now();
    await enrollTotp(db as never, 'u1', SECRET, totpCode(SECRET, Date.now()));
    const data = db.userTotp.create.mock.calls[0][0].data as { enrolledAt?: Date };
    expect(data.enrolledAt).toBeInstanceOf(Date);
    expect(data.enrolledAt!.getTime()).toBeGreaterThanOrEqual(before);
  });

  it('refuses a second enrollment', async () => {
    const db = makeDb();
    await enrollTotp(db as never, 'u1', SECRET, totpCode(SECRET, Date.now()));
    const err = await enrollTotp(db as never, 'u1', SECRET, totpCode(SECRET, Date.now())).catch((e) => e);
    expect(err).toBeInstanceOf(TotpError);
    expect(err.code).toBe('ALREADY_ENROLLED');
  });

  it('refuses a wrong code', async () => {
    const err = await enrollTotp(makeDb() as never, 'u1', SECRET, '000000').catch((e) => e);
    expect(err.code).toBe('INVALID_CODE');
  });
});

describe('replaceTotp', () => {
  const NEW = 'MFRGGZDFMZTWQ2LKNNWG23TPOBYXE43U';

  it('needs the current code', async () => {
    const db = makeDb();
    await enrollTotp(db as never, 'u1', SECRET, totpCode(SECRET, Date.now()));
    const err = await replaceTotp(db as never, 'u1', '000000', NEW, totpCode(NEW, Date.now())).catch((e) => e);
    expect(err.code).toBe('INVALID_CURRENT_CODE');
  });

  it('keeps enrolledAt and switches to the new secret', async () => {
    const db = makeDb();
    await enrollTotp(db as never, 'u1', SECRET, totpCode(SECRET, Date.now()));
    const before = db.stored!.enrolledAt;
    await replaceTotp(db as never, 'u1', totpCode(SECRET, Date.now()), NEW, totpCode(NEW, Date.now()));
    expect(db.stored!.enrolledAt).toBe(before);
    expect((await verifyUserTotp(db as never, 'u1', totpCode(NEW, Date.now()))).ok).toBe(true);
  });

  it('refuses when not enrolled', async () => {
    const err = await replaceTotp(makeDb() as never, 'u1', '1', NEW, '2').catch((e) => e);
    expect(err.code).toBe('NOT_ENROLLED');
  });
});

describe('getTotpStatus', () => {
  it('reports enrollment', async () => {
    expect(await getTotpStatus(makeDb() as never, 'u1')).toEqual({ enrolled: false, enrolledAt: null });
  });
});
