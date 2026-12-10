import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  getConfig: vi.fn(),
  setConfig: vi.fn(),
  deleteConfig: vi.fn(),
  requestToken: vi.fn(),
}));

vi.mock('@/lib/config/get-config', () => ({
  getConfig: h.getConfig,
  setConfig: h.setConfig,
  deleteConfig: h.deleteConfig,
}));
vi.mock('@/modules/commerce-gateway/infra/backends/shopify/client-credentials', async () => {
  const actual = await vi.importActual<typeof import('@/modules/commerce-gateway/infra/backends/shopify/client-credentials')>(
    '@/modules/commerce-gateway/infra/backends/shopify/client-credentials',
  );
  return { ...actual, requestClientCredentialsToken: h.requestToken };
});

import { PUT } from './config';
import { ShopifyTokenError } from '@/modules/commerce-gateway/infra/backends/shopify/client-credentials';
import { runWithContext } from '@/modules/identity/infra/als-tenant-context';
import { PermissionSet } from '@/modules/identity/domain/permission-set';
import { toFeatureKey } from '@/modules/identity/domain/feature-key';

const principal = {
  kind: 'user' as const,
  userId: 'u1',
  tenantId: 'default',
  permissions: PermissionSet.of([toFeatureKey('SETTINGS_ECOMMERCE')]),
};

function callPut(body: unknown) {
  const ctx = {
    request: new Request('http://test/api/ecommerce/config', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    params: {},
    locals: {},
  } as never;
  return runWithContext({ tenantId: 'default', principal }, async () => PUT(ctx));
}

const savedCredentials = () => (h.setConfig.mock.calls.find(([key]) => key === 'ecommerce.config')![1] as { credentials: Record<string, unknown> }).credentials;

beforeEach(() => {
  vi.clearAllMocks();
  h.getConfig.mockResolvedValue(undefined);
  h.requestToken.mockResolvedValue({ accessToken: 't', expiresAt: 0, shopDomain: 's.myshopify.com', clientId: 'cid' });
});

describe('PUT /api/ecommerce/config for Shopify', () => {
  it('checks Dev Dashboard app credentials with Shopify and masks the secret', async () => {
    const res = await callPut({
      provider: 'SHOPIFY',
      credentials: { shopDomain: 's.myshopify.com', clientId: 'cid', clientSecret: 'shpss_secret' },
    });
    expect(res.status).toBe(200);
    expect(h.requestToken).toHaveBeenCalledWith({ shopDomain: 's.myshopify.com', clientId: 'cid', clientSecret: 'shpss_secret' });
    expect(savedCredentials()).toMatchObject({ clientId: 'cid', clientSecret: 'shpss_secret' });
    expect(h.deleteConfig).toHaveBeenCalledWith('ecommerce.shopify_token');
    const body = (await res.json()) as { maskedCredentials: Record<string, unknown> };
    expect(body.maskedCredentials).toMatchObject({ clientId: 'cid', clientSecret: 'shps••••••••' });
  });

  it('rejects app credentials Shopify refuses, with the reason, and saves nothing', async () => {
    h.requestToken.mockRejectedValue(new ShopifyTokenError('The app is not installed on this store.', 'app_not_installed'));
    const res = await callPut({
      provider: 'SHOPIFY',
      credentials: { shopDomain: 's.myshopify.com', clientId: 'cid', clientSecret: 'bad' },
    });
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toContain('not installed');
    expect(h.setConfig).not.toHaveBeenCalled();
  });

  it('drops the old access token when switching to an app', async () => {
    h.getConfig.mockResolvedValue({ provider: 'SHOPIFY', credentials: { shopDomain: 's.myshopify.com', accessToken: 'shpat_old' } });
    await callPut({ provider: 'SHOPIFY', credentials: { shopDomain: 's.myshopify.com', accessToken: '', clientId: 'cid', clientSecret: 'sec' } });
    expect(savedCredentials()).not.toHaveProperty('accessToken');
  });

  it('drops the app credentials when switching to an access token, without calling Shopify', async () => {
    h.getConfig.mockResolvedValue({ provider: 'SHOPIFY', credentials: { shopDomain: 's.myshopify.com', clientId: 'cid', clientSecret: 'sec' } });
    await callPut({ provider: 'SHOPIFY', credentials: { shopDomain: 's.myshopify.com', accessToken: 'shpat_new' } });
    expect(savedCredentials()).toMatchObject({ accessToken: 'shpat_new' });
    expect(savedCredentials()).not.toHaveProperty('clientId');
    expect(savedCredentials()).not.toHaveProperty('clientSecret');
    expect(h.requestToken).not.toHaveBeenCalled();
  });

  it('keeps the stored secret when it is left blank', async () => {
    h.getConfig.mockResolvedValue({ provider: 'SHOPIFY', credentials: { shopDomain: 's.myshopify.com', clientId: 'cid', clientSecret: 'kept' } });
    await callPut({ provider: 'SHOPIFY', credentials: { shopDomain: 's.myshopify.com', clientId: 'cid', clientSecret: '' } });
    expect(savedCredentials()).toMatchObject({ clientSecret: 'kept' });
  });

  it('requires a token or both app credentials for a new config', async () => {
    const res = await callPut({ provider: 'SHOPIFY', credentials: { shopDomain: 's.myshopify.com', clientId: 'cid' } });
    expect(res.status).toBe(400);
  });
});
