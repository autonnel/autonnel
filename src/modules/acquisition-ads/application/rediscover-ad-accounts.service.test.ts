import { describe, it, expect, vi } from 'vitest';
import { RediscoverAdAccountsService } from './rediscover-ad-accounts.service';
import { AdAccountConnection } from '../domain/connection/ad-account-connection';
import { SealedToken } from '../domain/value-objects/sealed-token';
import type { DiscoveredAdAccount } from './ports/outbound';
import { metaCapability } from '../infra/platforms/meta/capability';

const sealed = (plain: string) => SealedToken.of({ ciphertext: `c:${plain}`, iv: 'iv', tokenVersion: 1 });

function conn(id: string, externalAccountId: string, token: string, opts: { kind?: 'OAUTH' | 'TOKEN'; platform?: string; expiresAt?: Date } = {}) {
  return AdAccountConnection.connect({
    id,
    platform: (opts.platform ?? 'META') as never,
    externalAccountId,
    accessToken: sealed(token),
    refreshToken: sealed(`r-${token}`),
    accessTokenExpiresAt: opts.expiresAt ?? new Date('2027-01-01T00:00:00Z'),
    grantedScopes: metaCapability.requiredConversionScopes,
    requiredConversionScopes: metaCapability.requiredConversionScopes,
    displayName: id,
    credentialKind: opts.kind ?? 'OAUTH',
  });
}

function setup(existing: AdAccountConnection[], byToken: Record<string, DiscoveredAdAccount[] | Error>) {
  const saved = new Map(existing.map((c) => [c.id, c]));
  const savedMeta: string[] = [];
  const listCalls: string[] = [];
  let n = 0;
  const svc = new RediscoverAdAccountsService({
    accountDiscoveryFor: () => ({
      platform: 'META',
      listAccounts: async ({ accessToken }) => {
        listCalls.push(accessToken);
        const r = byToken[accessToken];
        if (r instanceof Error) throw r;
        return r ?? [];
      },
    }),
    discoveryFor: () => ({ discover: async () => [] }),
    tokenCipher: {
      seal: async () => { throw new Error('rediscovery must reuse the stored grant'); },
      open: async (t) => t.ciphertext.slice(2),
    },
    connectionRepo: {
      findById: async (id) => saved.get(id) ?? null,
      findByPlatformAccount: async () => null,
      list: async () => [...saved.values()],
      save: async (c) => { saved.set(c.id, c); },
      saveDiscoveredMeta: async (m) => { savedMeta.push(m.externalAccountId); },
    },
    newId: () => `new-${n++}`,
    logger: { info: vi.fn(), warn: vi.fn() },
  });
  return { svc, saved, savedMeta, listCalls };
}

const acct = (id: string, extra: Partial<DiscoveredAdAccount> = {}): DiscoveredAdAccount =>
  ({ externalAccountId: id, name: `name ${id}`, currency: null, timezone: null, ...extra });

describe('RediscoverAdAccountsService', () => {
  it('connects accounts a stored grant can now see, reusing that grant, and skips known ones', async () => {
    const { svc, saved, savedMeta, listCalls } = setup(
      [conn('a', 'act_1', 'tok-A'), conn('b', 'act_2', 'tok-A')],
      { 'tok-A': [acct('act_1'), acct('act_2'), acct('act_3', { currency: 'USD', timezone: 'UTC' })] },
    );

    const result = await svc.rediscover();

    expect(listCalls).toEqual(['tok-A']);
    expect(result).toEqual({ grants: 1, failedGrants: 0, newConnectionIds: ['new-0'] });
    const created = saved.get('new-0')!;
    expect(created.externalAccountId).toBe('act_3');
    expect(created.displayName).toBe('name act_3');
    expect(created.credentialKind).toBe('OAUTH');
    expect(created.status).toBe('ACTIVE');
    expect(created.accessToken.ciphertext).toBe('c:tok-A');
    expect(created.refreshToken.ciphertext).toBe('c:r-tok-A');
    expect(savedMeta).toEqual(['act_3']);
  });

  it('lists each distinct grant once and does not double-create an account two grants share', async () => {
    const { svc, saved } = setup(
      [conn('a', 'act_1', 'tok-A'), conn('b', 'act_2', 'tok-B')],
      { 'tok-A': [acct('act_9')], 'tok-B': [acct('act_9'), acct('act_2')] },
    );

    const result = await svc.rediscover();

    expect(result.grants).toBe(2);
    expect(result.newConnectionIds).toHaveLength(1);
    expect([...saved.values()].filter((c) => c.externalAccountId === 'act_9')).toHaveLength(1);
  });

  it('ignores token-pasted connections and keeps going when one grant fails', async () => {
    const { svc, listCalls } = setup(
      [conn('t', '123', 'pasted', { kind: 'TOKEN', platform: 'FACEBOOK' }), conn('a', 'act_1', 'tok-A'), conn('b', 'act_2', 'tok-B')],
      { 'tok-A': new Error('META adaccounts 400'), 'tok-B': [acct('act_5')] },
    );

    const result = await svc.rediscover();

    expect(listCalls.sort()).toEqual(['tok-A', 'tok-B']);
    expect(result.failedGrants).toBe(1);
    expect(result.newConnectionIds).toEqual(['new-0']);
  });
});
