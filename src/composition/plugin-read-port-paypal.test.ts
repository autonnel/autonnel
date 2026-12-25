import { beforeEach, describe, expect, it, vi } from 'vitest';

const { accounts, credentials, issued } = vi.hoisted(() => ({
  accounts: [] as Array<{ id: string; name: string; isActive: boolean; settings: Record<string, unknown> }>,
  credentials: new Map<string, Record<string, string>>(),
  issued: [] as Array<Record<string, string>>,
}));

vi.mock('../lib/payments/accounts', () => ({
  listPaymentAccounts: vi.fn(async (provider: string) => (provider === 'PAYPAL' ? accounts : [])),
  getPaymentAccountCredentials: vi.fn(async (id: string) => credentials.get(id) ?? null),
}));
vi.mock('../modules/payments/infra/providers/provider-factory', () => ({
  createPaymentProvider: (_slug: string, config: Record<string, string>) => ({
    issueAccessToken: async () => {
      issued.push(config);
      if (config.clientSecret === 'bad') throw new Error('PayPal auth failed (401)');
      return `tok_${config.clientId}`;
    },
  }),
}));

import { readPaypalAccessTokens } from './plugin-read-port-paypal';

beforeEach(() => {
  accounts.length = 0;
  credentials.clear();
  issued.length = 0;
});

describe('readPaypalAccessTokens', () => {
  it('returns a token per active account without the secret, and reports a refused account on its row', async () => {
    accounts.push(
      { id: 'a1', name: 'Live', isActive: true, settings: { mode: 'live', enableCardFields: true } },
      { id: 'a2', name: 'Old', isActive: false, settings: { mode: 'live' } },
      { id: 'a3', name: 'Sandbox', isActive: true, settings: { mode: 'sandbox' } },
      { id: 'a4', name: 'Broken', isActive: true, settings: {} },
    );
    credentials.set('a1', { clientId: 'c1', clientSecret: 's1' });
    credentials.set('a3', { clientId: 'c3', clientSecret: 's3' });
    credentials.set('a4', { clientId: 'c4', clientSecret: 'bad' });

    const rows = await readPaypalAccessTokens();
    expect(rows).toEqual([
      { accountId: 'a1', name: 'Live', mode: 'live', accessToken: 'tok_c1', validForSeconds: 300, error: null },
      { accountId: 'a3', name: 'Sandbox', mode: 'sandbox', accessToken: 'tok_c3', validForSeconds: 300, error: null },
      { accountId: 'a4', name: 'Broken', mode: 'live', accessToken: null, validForSeconds: 0, error: 'PayPal auth failed (401)' },
    ]);
    expect(JSON.stringify(rows)).not.toContain('s1');
    // Settings reach the factory, so mode picks the host; non-string settings are dropped.
    expect(issued.find((c) => c.clientId === 'c3')).toMatchObject({ mode: 'sandbox' });
    expect(issued[0]).not.toHaveProperty('enableCardFields');
  });
});
