import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  accounts: [] as Array<{ id: string; isActive: boolean }>,
  create: vi.fn(),
  resolveIntentAccount: vi.fn(),
}));

vi.mock('../lib/plugins/payment-providers', () => ({
  getPluginPaymentProvider: () => ({ pluginName: 'p', provider: { create: h.create } }),
}));
vi.mock('./plugin-runtime', () => ({ makePluginRuntime: () => ({}) }));
vi.mock('../lib/payments/accounts', () => ({ listPaymentAccounts: async () => h.accounts }));
vi.mock('../lib/payments/resolve-account', () => ({ resolveIntentAccount: h.resolveIntentAccount }));

import { webhookParserFor } from './make-payments';
import { registerPaymentProvider, unregisterPaymentProvider } from '../lib/adapters/payment/registry';

beforeEach(() => {
  h.accounts = [{ id: 'a1', isActive: false }, { id: 'a2', isActive: true }];
  h.create.mockReset();
  h.resolveIntentAccount.mockReset();
});

describe('webhookParserFor', () => {
  it('builds the parser from an empty config when the factory accepts it', async () => {
    const parser = { parseWebhook: vi.fn() };
    h.create.mockReturnValue(parser);
    expect(await webhookParserFor('ACME')).toBe(parser);
    expect(h.create).toHaveBeenCalledWith({}, expect.anything());
    expect(h.resolveIntentAccount).not.toHaveBeenCalled();
  });

  it('falls back to any account of the slug, even an inactive one, when the empty factory throws', async () => {
    const parser = { parseWebhook: vi.fn() };
    h.create.mockImplementation((config: Record<string, string>) => {
      if (!config.appId) throw new Error('not configured');
      return parser;
    });
    h.resolveIntentAccount.mockResolvedValue({ accountId: 'a1', provider: 'ACME', config: { appId: 'A' }, bindingSettings: {} });
    expect(await webhookParserFor('ACME')).toBe(parser);
    expect(h.resolveIntentAccount).toHaveBeenCalledWith({ provider: 'ACME', accountId: 'a1', bindingSettings: null });
  });

  it('fills missing binding fields so a fresh account without a legacy siteId still parses', async () => {
    registerPaymentProvider({ paymentMethod: 'photonpay', dbProvider: 'PHOTONPAY', bindingFields: [{ key: 'siteId', label: 'Site ID', type: 'text' }] } as never);
    try {
      h.accounts = [{ id: 'fresh', isActive: true }];
      const parser = { parseWebhook: vi.fn() };
      h.create.mockImplementation((config: Record<string, string>) => {
        if (!config.siteId) throw new Error('siteId is required');
        return parser;
      });
      h.resolveIntentAccount.mockResolvedValue({ accountId: 'fresh', provider: 'PHOTONPAY', config: { appId: 'A' }, bindingSettings: {} });
      expect(await webhookParserFor('PHOTONPAY')).toBe(parser);
      expect(h.create).toHaveBeenLastCalledWith({ appId: 'A', siteId: 'webhook-parse' }, expect.anything());
    } finally {
      unregisterPaymentProvider('PHOTONPAY');
    }
  });

  it('tries accounts in order until one builds', async () => {
    const parser = { parseWebhook: vi.fn() };
    h.create.mockImplementation((config: Record<string, string>) => {
      if (config.appId !== 'good') throw new Error('not configured');
      return parser;
    });
    h.resolveIntentAccount.mockImplementation(async ({ accountId }: { accountId: string }) => ({
      accountId, provider: 'ACME', config: { appId: accountId === 'a1' ? 'broken' : 'good' }, bindingSettings: {},
    }));
    expect(await webhookParserFor('ACME')).toBe(parser);
    expect(h.resolveIntentAccount).toHaveBeenCalledTimes(2);
  });

  it('throws the last error when no account builds', async () => {
    h.create.mockImplementation(() => {
      throw new Error('not configured');
    });
    h.resolveIntentAccount.mockResolvedValue({ accountId: 'a1', provider: 'ACME', config: {}, bindingSettings: {} });
    await expect(webhookParserFor('ACME')).rejects.toThrow('not configured');
  });

  it('returns null when the slug has no account', async () => {
    h.accounts = [];
    expect(await webhookParserFor('ACME')).toBeNull();
    expect(h.create).not.toHaveBeenCalled();
  });
});
