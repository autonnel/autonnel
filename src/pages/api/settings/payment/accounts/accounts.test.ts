import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = {
  id: string;
  provider: string;
  name: string;
  credentials: Record<string, string>;
  settings: Record<string, unknown>;
  isActive: boolean;
  boundDomains: { id: string; host: string }[];
};

const h = vi.hoisted(() => ({
  rows: new Map<string, Row>(),
  referenced: new Set<string>(),
  denied: new Set<string>(),
  seq: 0,
  detect: vi.fn(),
}));

vi.mock('@/lib/payments/paypal-environment', async () => {
  const actual = await vi.importActual<typeof import('@/lib/payments/paypal-environment')>('@/lib/payments/paypal-environment');
  return { ...actual, detectPayPalEnvironment: h.detect };
});

vi.mock('@/modules/identity/application/principal-resolution', () => {
  class ForbiddenError extends Error {}
  return {
    ForbiddenError,
    requireFeature: (key: string) => {
      if (h.denied.has(key)) throw new ForbiddenError(key);
    },
  };
});
vi.mock('@/modules/identity/domain/feature-key', () => ({ toFeatureKey: (k: string) => k }));

vi.mock('@/lib/payments/accounts', async () => {
  const actual = await vi.importActual<typeof import('@/lib/payments/accounts')>('@/lib/payments/accounts');
  const pub = (r: Row) => {
    const { credentials: _c, ...rest } = r;
    return { ...rest, createdAt: new Date(0), updatedAt: new Date(0) };
  };
  return {
    PaymentAccountInUseError: actual.PaymentAccountInUseError,
    PaymentAccountNameTakenError: actual.PaymentAccountNameTakenError,
    PaymentBindingError: actual.PaymentBindingError,
    listPaymentAccounts: async (provider?: string) =>
      [...h.rows.values()].filter((r) => !provider || r.provider === provider).map(pub),
    getPaymentAccount: async (id: string) => (h.rows.has(id) ? pub(h.rows.get(id)!) : null),
    getPaymentAccountCredentials: async (id: string) => (h.rows.has(id) ? { ...h.rows.get(id)!.credentials } : null),
    createPaymentAccount: async (input: Omit<Row, 'id' | 'boundDomains' | 'settings' | 'isActive'> & Partial<Row>) => {
      if ([...h.rows.values()].some((r) => r.name === input.name.trim())) throw new actual.PaymentAccountNameTakenError();
      const row: Row = {
        id: `acc_${++h.seq}`,
        provider: input.provider,
        name: input.name.trim(),
        credentials: { ...input.credentials },
        settings: input.settings ?? {},
        isActive: input.isActive ?? true,
        boundDomains: [],
      };
      h.rows.set(row.id, row);
      return pub(row);
    },
    updatePaymentAccount: async (id: string, patch: Partial<Row>) => {
      const row = h.rows.get(id);
      if (!row) throw new actual.PaymentBindingError('ACCOUNT_NOT_FOUND');
      if (patch.name !== undefined) row.name = patch.name.trim();
      if (patch.settings !== undefined) row.settings = patch.settings;
      if (patch.isActive !== undefined) row.isActive = patch.isActive;
      for (const [k, v] of Object.entries(patch.credentials ?? {})) {
        if (v !== '' && v !== '****') row.credentials[k] = v;
      }
      return pub(row);
    },
    deletePaymentAccount: async (id: string) => {
      const row = h.rows.get(id);
      if (row?.boundDomains.length) throw new actual.PaymentAccountInUseError('bound');
      if (h.referenced.has(id)) throw new actual.PaymentAccountInUseError('referenced');
      h.rows.delete(id);
    },
  };
});

import { GET as LIST, POST } from './index';
import { GET, PATCH, DELETE } from './[id]';

function call(handler: unknown, method: string, opts: { id?: string; body?: unknown; query?: string } = {}) {
  const url = `http://x/api/settings/payment/accounts${opts.id ? `/${opts.id}` : ''}${opts.query ?? ''}`;
  return (handler as any)({
    request: new Request(url, {
      method,
      headers: opts.body !== undefined ? { 'content-type': 'application/json' } : {},
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    }),
    params: opts.id ? { id: opts.id } : {},
    locals: {},
  }) as Promise<Response>;
}

const stripeInput = {
  provider: 'STRIPE',
  name: 'Main Stripe',
  credentials: { publishableKey: 'pk_test_1', secretKey: 'sk_test_secret' },
  settings: { mode: 'sandbox' },
};

beforeEach(() => {
  h.rows.clear();
  h.referenced.clear();
  h.denied.clear();
  h.seq = 0;
  h.detect.mockReset();
  h.detect.mockResolvedValue('sandbox');
});

describe('POST /api/settings/payment/accounts', () => {
  it('requires SETTINGS_PAYMENT', async () => {
    h.denied.add('SETTINGS_PAYMENT');
    const res = await call(POST, 'POST', { body: stripeInput });
    expect(res.status).toBe(403);
    expect(h.rows.size).toBe(0);
  });

  it('creates an account and GET returns its secrets masked', async () => {
    const res = await call(POST, 'POST', { body: stripeInput });
    expect(res.status).toBe(201);
    const created = (await res.json()) as any;
    expect(created.credentials).toEqual({ publishableKey: 'pk_test_1', secretKey: '****' });
    expect(h.rows.get(created.id)!.credentials.secretKey).toBe('sk_test_secret');

    const got = (await (await call(GET, 'GET', { id: created.id })).json()) as any;
    expect(got).toMatchObject({ id: created.id, provider: 'STRIPE', name: 'Main Stripe', isActive: true, boundDomains: [] });
    expect(got.credentials).toEqual({ publishableKey: 'pk_test_1', secretKey: '****' });
    expect(got.createdAt).toBeUndefined();
    expect(JSON.stringify(got)).not.toContain('sk_test_secret');

    const list = (await (await call(LIST, 'GET', { query: '?provider=STRIPE' })).json()) as any[];
    expect(list.map((a) => a.id)).toEqual([created.id]);
    expect(JSON.stringify(list)).not.toContain('sk_test_secret');
  });

  it('rejects an empty name, an unknown provider and a duplicate name', async () => {
    expect((await call(POST, 'POST', { body: { ...stripeInput, name: '  ' } })).status).toBe(400);
    expect((await call(POST, 'POST', { body: { ...stripeInput, provider: 'NOPE' } })).status).toBe(400);
    expect((await call(POST, 'POST', { body: stripeInput })).status).toBe(201);
    const dup = await call(POST, 'POST', { body: stripeInput });
    expect(dup.status).toBe(409);
  });

  it('requires a clientId and a clientSecret for PayPal accounts', async () => {
    const body = { provider: 'PAYPAL', name: 'PP', credentials: { clientSecret: 's' } };
    expect((await call(POST, 'POST', { body })).status).toBe(400);
    const noSecret = await call(POST, 'POST', { body: { ...body, credentials: { clientId: 'cid' } } });
    expect(noSecret.status).toBe(400);
    expect(await noSecret.json()).toEqual({ error: 'clientSecret is required for PayPal accounts' });
    const ok = await call(POST, 'POST', { body: { ...body, credentials: { clientId: 'cid', clientSecret: 's' } } });
    expect(ok.status).toBe(201);
  });

  it('stores the PayPal mode detected from the credentials, not the submitted one', async () => {
    const body = {
      provider: 'PAYPAL',
      name: 'PP',
      credentials: { clientId: 'cid', clientSecret: 'sec' },
      settings: { mode: 'live', enableCardFields: true },
    };
    const res = await call(POST, 'POST', { body });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as any;
    expect(h.detect).toHaveBeenCalledWith('cid', 'sec');
    expect(h.rows.get(id)!.settings).toEqual({ mode: 'sandbox', enableCardFields: true });
  });

  it('rejects PayPal credentials no environment accepts, and reports PayPal outages as 502', async () => {
    const { PayPalCredentialsError } = await import('@/lib/payments/paypal-environment');
    const body = { provider: 'PAYPAL', name: 'PP', credentials: { clientId: 'cid', clientSecret: 'bad' } };
    h.detect.mockRejectedValueOnce(new PayPalCredentialsError('PayPal rejected this Client ID and Secret', 'invalid'));
    const invalid = await call(POST, 'POST', { body });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ error: 'PayPal rejected this Client ID and Secret' });
    h.detect.mockRejectedValueOnce(new PayPalCredentialsError('Could not reach PayPal', 'unreachable'));
    expect((await call(POST, 'POST', { body })).status).toBe(502);
    expect(h.rows.size).toBe(0);
  });

  it('lets PAYMENT readers list but not write', async () => {
    h.denied.add('SETTINGS_PAYMENT');
    expect((await call(LIST, 'GET')).status).toBe(200);
    h.denied.add('PAYMENT');
    expect((await call(LIST, 'GET')).status).toBe(403);
  });
});

describe('PATCH /api/settings/payment/accounts/:id', () => {
  it('keeps the stored secret when the input is masked', async () => {
    const { id } = (await (await call(POST, 'POST', { body: stripeInput })).json()) as any;
    const res = await call(PATCH, 'PATCH', {
      id,
      body: { name: 'Renamed', credentials: { publishableKey: 'pk_test_2', secretKey: '****' }, isActive: false },
    });
    expect(res.status).toBe(200);
    expect(h.rows.get(id)!.credentials).toEqual({ publishableKey: 'pk_test_2', secretKey: 'sk_test_secret' });
    const body = (await res.json()) as any;
    expect(body).toMatchObject({ name: 'Renamed', isActive: false });
    expect(body.credentials.secretKey).toBe('****');
  });

  it('re-detects the PayPal mode with the stored secret when the input is masked', async () => {
    const created = await call(POST, 'POST', {
      body: { provider: 'PAYPAL', name: 'PP', credentials: { clientId: 'old', clientSecret: 'stored' } },
    });
    const { id } = (await created.json()) as any;
    h.detect.mockClear();
    h.detect.mockResolvedValueOnce('live');
    const res = await call(PATCH, 'PATCH', {
      id,
      body: { credentials: { clientId: 'new', clientSecret: '****' }, settings: { mode: 'sandbox' } },
    });
    expect(res.status).toBe(200);
    expect(h.detect).toHaveBeenCalledWith('new', 'stored');
    expect(h.rows.get(id)!.settings).toEqual({ mode: 'live' });
  });

  it('keeps the PayPal mode and skips PayPal when only the name or status changes', async () => {
    const created = await call(POST, 'POST', {
      body: { provider: 'PAYPAL', name: 'PP', credentials: { clientId: 'cid', clientSecret: 's' } },
    });
    const { id } = (await created.json()) as any;
    h.detect.mockClear();
    expect((await call(PATCH, 'PATCH', { id, body: { name: 'Renamed', isActive: false } })).status).toBe(200);
    expect(h.detect).not.toHaveBeenCalled();
    expect(h.rows.get(id)!.settings).toEqual({ mode: 'sandbox' });
  });

  it('deactivates a PayPal account that has no clientId', async () => {
    h.rows.set('pp_legacy', {
      id: 'pp_legacy', provider: 'PAYPAL', name: 'Legacy', credentials: { clientSecret: 's' }, settings: { mode: 'live' }, isActive: true, boundDomains: [],
    });
    const res = await call(PATCH, 'PATCH', { id: 'pp_legacy', body: { isActive: false } });
    expect(res.status).toBe(200);
    expect(h.rows.get('pp_legacy')!.isActive).toBe(false);
    expect(h.detect).not.toHaveBeenCalled();
  });

  it('accepts a stored or incoming client_id, and rejects credentials with neither key', async () => {
    h.rows.set('pp_snake', {
      id: 'pp_snake', provider: 'PAYPAL', name: 'Snake', credentials: { client_id: 'cid', clientSecret: 's' }, settings: {}, isActive: true, boundDomains: [],
    });
    expect((await call(PATCH, 'PATCH', { id: 'pp_snake', body: { credentials: { clientSecret: 'new' } } })).status).toBe(200);
    expect(h.detect).toHaveBeenLastCalledWith('cid', 'new');

    h.rows.set('pp_none', {
      id: 'pp_none', provider: 'PAYPAL', name: 'None', credentials: { clientSecret: 's' }, settings: {}, isActive: true, boundDomains: [],
    });
    expect((await call(PATCH, 'PATCH', { id: 'pp_none', body: { credentials: { client_id: 'incoming' } } })).status).toBe(200);
    expect(h.detect).toHaveBeenLastCalledWith('incoming', 's');

    h.rows.set('pp_empty', {
      id: 'pp_empty', provider: 'PAYPAL', name: 'Empty', credentials: { clientSecret: 's' }, settings: {}, isActive: true, boundDomains: [],
    });
    const res = await call(PATCH, 'PATCH', { id: 'pp_empty', body: { credentials: { clientSecret: 'other' } } });
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error).toMatch(/clientId/);
  });

  it('returns 404 for an unknown account and 403 without SETTINGS_PAYMENT', async () => {
    expect((await call(PATCH, 'PATCH', { id: 'missing', body: { name: 'x' } })).status).toBe(404);
    const { id } = (await (await call(POST, 'POST', { body: stripeInput })).json()) as any;
    h.denied.add('SETTINGS_PAYMENT');
    expect((await call(PATCH, 'PATCH', { id, body: { name: 'x' } })).status).toBe(403);
  });
});

describe('DELETE /api/settings/payment/accounts/:id', () => {
  it('refuses an account bound to a domain', async () => {
    const { id } = (await (await call(POST, 'POST', { body: stripeInput })).json()) as any;
    h.rows.get(id)!.boundDomains = [{ id: 'd1', host: 'shop.example.com' }];
    const res = await call(DELETE, 'DELETE', { id });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'account is bound to a domain' });
    expect(h.rows.has(id)).toBe(true);
  });

  it('refuses an account referenced by an intent', async () => {
    const { id } = (await (await call(POST, 'POST', { body: stripeInput })).json()) as any;
    h.referenced.add(id);
    const res = await call(DELETE, 'DELETE', { id });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'account is used by existing payments' });
  });

  it('deletes an unused account', async () => {
    const { id } = (await (await call(POST, 'POST', { body: stripeInput })).json()) as any;
    const res = await call(DELETE, 'DELETE', { id });
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
    expect(h.rows.has(id)).toBe(false);
  });
});

describe('credential masking', () => {
  it('shows binding-field values (legacy Site ID) and masks unknown keys', async () => {
    const { registerPaymentProvider, unregisterPaymentProvider } = await import('@/lib/adapters/payment/registry');
    registerPaymentProvider({
      paymentMethod: 'testpay',
      dbProvider: 'TESTPAY',
      eventTypes: { clickEvents: [], successEvents: [], errorEvent: 'X' },
      display: { label: 'T', badgeClass: '' },
      displayName: 'Test Pay',
      formFields: [{ key: 'appId', label: 'App ID', type: 'text' }],
      bindingFields: [{ key: 'siteId', label: 'Site ID', type: 'text' }],
      details: {},
      statsColumns: [],
    });
    try {
      h.rows.set('legacy', {
        id: 'legacy',
        provider: 'TESTPAY',
        name: 'Legacy',
        credentials: { appId: 'app', siteId: 'site-1', accessToken: 'tok' },
        settings: {},
        isActive: true,
        boundDomains: [],
      });
      const got = (await (await call(GET, 'GET', { id: 'legacy' })).json()) as any;
      expect(got.credentials).toEqual({ appId: 'app', siteId: 'site-1', accessToken: '****' });
    } finally {
      unregisterPaymentProvider('TESTPAY');
    }
  });
});
