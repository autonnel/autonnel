import { describe, it, expect, vi } from 'vitest';
import { PrismaConnectionRepository } from './connection.repository';

function fakeDelegate() {
  return {
    findFirst: vi.fn(async () => null),
    findMany: vi.fn(async () => []),
    upsert: vi.fn(async () => ({})),
    updateMany: vi.fn(async () => ({ count: 1 })),
  };
}

describe('PrismaConnectionRepository.saveDiscoveredMeta', () => {
  it('writes both fields when discovery returned both', async () => {
    const conn = fakeDelegate();
    const repo = new PrismaConnectionRepository(conn as never);
    await repo.saveDiscoveredMeta({ platform: 'META' as never, externalAccountId: 'act_1', currency: 'USD', timezone: 'America/New_York' });

    expect(conn.updateMany).toHaveBeenCalledWith({
      where: { platform: 'META', externalAccountId: 'act_1' },
      data: { reportingCurrency: 'USD', reportingTimezone: 'America/New_York' },
    });
  });

  it('omits a field entirely rather than writing null, so a prior sync value is not clobbered', async () => {
    const conn = fakeDelegate();
    const repo = new PrismaConnectionRepository(conn as never);
    await repo.saveDiscoveredMeta({ platform: 'TIKTOK' as never, externalAccountId: '111', currency: null, timezone: null });

    expect(conn.updateMany).not.toHaveBeenCalled();
  });

  it('writes only the field that was discovered', async () => {
    const conn = fakeDelegate();
    const repo = new PrismaConnectionRepository(conn as never);
    await repo.saveDiscoveredMeta({ platform: 'GOOGLE' as never, externalAccountId: '123', currency: null, timezone: 'UTC' });

    expect(conn.updateMany).toHaveBeenCalledWith({
      where: { platform: 'GOOGLE', externalAccountId: '123' },
      data: { reportingTimezone: 'UTC' },
    });
  });
});

describe('PrismaConnectionRepository displayName', () => {
  const sealed = { ciphertext: 'c', iv: 'iv', tokenVersion: 1 };
  const row = {
    id: 'conn-1',
    platform: 'FACEBOOK',
    externalAccountId: '123',
    displayName: 'Main pixel',
    status: 'ACTIVE',
    accessToken: sealed,
    refreshToken: sealed,
    accessTokenExpiresAt: new Date('2030-01-01'),
    grantedScopes: [],
    requiredScopes: [],
    destinations: [],
  };

  it('round-trips displayName through load and save', async () => {
    const conn = fakeDelegate();
    conn.findFirst.mockResolvedValueOnce(row as never);
    const repo = new PrismaConnectionRepository(conn as never);

    const loaded = await repo.findById('conn-1');
    expect(loaded?.displayName).toBe('Main pixel');

    loaded!.rename('Renamed');
    await repo.save(loaded!);
    const args = (conn.upsert.mock.calls as unknown as unknown[][])[0][0] as { create: Record<string, unknown>; update: Record<string, unknown> };
    expect(args.create.displayName).toBe('Renamed');
    expect(args.update.displayName).toBe('Renamed');
  });

  it('loads a legacy row without displayName as null', async () => {
    const conn = fakeDelegate();
    conn.findFirst.mockResolvedValueOnce({ ...row, displayName: null } as never);
    const repo = new PrismaConnectionRepository(conn as never);
    expect((await repo.findById('conn-1'))?.displayName).toBeNull();
  });
});
