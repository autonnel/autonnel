import { describe, it, expect } from 'vitest';
import { UpdateTokenConnectionService } from './update-token-connection.service';
import { AdAccountConnection } from '../domain/connection/ad-account-connection';
import { SealedToken } from '../domain/value-objects/sealed-token';
import type { PlatformRef } from '../domain/value-objects/platform-ref';

function setup(platform: 'FACEBOOK' | 'META', displayName: string | null) {
  const token = SealedToken.of({ ciphertext: 'c:old', iv: 'iv', tokenVersion: 1 });
  const conn = AdAccountConnection.connect({
    id: 'conn-1',
    platform: platform as PlatformRef,
    externalAccountId: '123456',
    accessToken: token,
    refreshToken: token,
    accessTokenExpiresAt: new Date(Date.now() + 60_000),
    grantedScopes: [],
    requiredConversionScopes: [],
    displayName,
  });
  let saves = 0;
  const svc = new UpdateTokenConnectionService({
    tokenCipher: {
      seal: async (plaintext: string, tokenVersion: number) =>
        SealedToken.of({ ciphertext: `c:${plaintext}`, iv: 'iv', tokenVersion }),
      open: async () => '',
    },
    connectionRepo: {
      findById: async () => conn,
      findByPlatformAccount: async () => null,
      list: async () => [conn],
      save: async () => { saves += 1; },
      saveDiscoveredMeta: async () => {},
    },
  });
  return { svc, conn, saves: () => saves };
}

describe('UpdateTokenConnectionService', () => {
  it('persists a rename without credentials', async () => {
    const { svc, conn, saves } = setup('FACEBOOK', null);
    const res = await svc.update({ connectionId: 'conn-1', name: '  Main pixel  ' });
    expect(res.updated).toBe(true);
    expect(conn.displayName).toBe('Main pixel');
    expect(saves()).toBe(1);
  });

  it('renames OAuth connections that have no token spec', async () => {
    const { svc, conn } = setup('META', 'Old');
    await svc.update({ connectionId: 'conn-1', name: 'New' });
    expect(conn.displayName).toBe('New');
  });

  it('does not save when the name is unchanged and no credentials are given', async () => {
    const { svc, saves } = setup('FACEBOOK', 'Same');
    const res = await svc.update({ connectionId: 'conn-1', name: 'Same' });
    expect(res.updated).toBe(false);
    expect(saves()).toBe(0);
  });

  it('applies a rename together with a token rotation in one save', async () => {
    const { svc, conn, saves } = setup('FACEBOOK', 'Old');
    await svc.update({ connectionId: 'conn-1', name: 'New', credentials: { accessToken: 'EAA-new' } });
    expect(conn.displayName).toBe('New');
    expect(conn.accessToken.ciphertext).toBe('c:EAA-new');
    expect(saves()).toBe(1);
  });
});
