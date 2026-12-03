import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  config: undefined as unknown,
  inUse: ['EUR', 'USD'] as string[],
  refresh: vi.fn(),
}));

vi.mock('@/lib/config/get-config', () => ({
  getConfig: async () => h.config,
  setConfig: async (_k: string, v: unknown) => { h.config = v; },
}));
vi.mock('@/lib/currency/rates', async () => {
  const actual = await vi.importActual<typeof import('@/lib/currency/rates')>('@/lib/currency/rates');
  return {
    ...actual,
    refreshAutoRates: h.refresh,
    currenciesInUse: async () => h.inUse,
    rateInfo: async (_d: string, from: string, to: string) => (from === to ? { rate: 1, date: '2026-11-16' } : null),
  };
});

import { GET, PUT } from './currency';
import { runWithContext } from '@/modules/identity/infra/als-tenant-context';
import { PermissionSet } from '@/modules/identity/domain/permission-set';
import { toFeatureKey } from '@/modules/identity/domain/feature-key';

const principal = (keys: string[]) => ({
  kind: 'user' as const,
  userId: 'u1',
  tenantId: 'default',
  permissions: PermissionSet.of(keys.map(toFeatureKey)),
});

function ctx(method: 'GET' | 'PUT', body?: unknown) {
  return {
    request: new Request('http://test/api/analytics/currency', {
      method,
      headers: body !== undefined ? { 'content-type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }),
    params: {},
    locals: {},
  } as never;
}

const as = (keys: string[]) => ({
  get: () => runWithContext({ tenantId: 'default', principal: principal(keys) }, async () => GET(ctx('GET'))),
  put: (body: unknown) => runWithContext({ tenantId: 'default', principal: principal(keys) }, async () => PUT(ctx('PUT', body))),
});
const admin = as(['SETTINGS_CURRENCY']);

beforeEach(() => {
  h.config = undefined;
  h.refresh.mockReset();
  h.refresh.mockResolvedValue({ written: 1 });
});

describe('/api/analytics/currency', () => {
  it('GET returns defaults and a row per currency in use', async () => {
    const res = await admin.get();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      settings: { reportingCurrency: 'USD', mode: 'auto', manualRates: {} },
      rows: [
        { currency: 'EUR', rate: null, date: null },
        { currency: 'USD', rate: 1, date: '2026-11-16' },
      ],
    });
  });

  it('PUT saves valid settings', async () => {
    const settings = { reportingCurrency: 'EUR', mode: 'manual', manualRates: { USD: 0.92 } };
    const res = await admin.put({ settings });
    expect(res.status).toBe(200);
    expect(h.config).toEqual(settings);
    expect(((await res.json()) as { settings: unknown }).settings).toEqual(settings);
  });

  it('PUT rejects an unknown ISO code', async () => {
    expect((await admin.put({ settings: { reportingCurrency: 'ZZZ', mode: 'auto', manualRates: {} } })).status).toBe(400);
    expect((await admin.put({ settings: { reportingCurrency: 'USD', mode: 'manual', manualRates: { QQQ: 1 } } })).status).toBe(400);
    expect(h.config).toBeUndefined();
  });

  it('PUT rejects non-positive manual rates', async () => {
    for (const bad of [0, -1, Number.NaN, 'x']) {
      const res = await admin.put({ settings: { reportingCurrency: 'USD', mode: 'manual', manualRates: { EUR: bad } } });
      expect(res.status).toBe(400);
    }
  });

  it('PUT rejects an invalid mode', async () => {
    expect((await admin.put({ settings: { reportingCurrency: 'USD', mode: 'weird', manualRates: {} } })).status).toBe(400);
  });

  it('requires settings.currency', async () => {
    const nobody = as(['SETTINGS_LOCALIZATION']);
    expect((await nobody.get()).status).toBe(403);
    expect((await nobody.put({ settings: { reportingCurrency: 'USD', mode: 'auto', manualRates: {} } })).status).toBe(403);
  });

  it('PUT in auto mode refreshes rates immediately; manual mode does not', async () => {
    await admin.put({ settings: { reportingCurrency: 'USD', mode: 'auto', manualRates: {} } });
    expect(h.refresh).toHaveBeenCalledTimes(1);
    await admin.put({ settings: { reportingCurrency: 'USD', mode: 'manual', manualRates: { EUR: 1.1 } } });
    expect(h.refresh).toHaveBeenCalledTimes(1);
  });

  it('a failed refresh does not fail the save', async () => {
    h.refresh.mockRejectedValue(new Error('down'));
    const res = await admin.put({ settings: { reportingCurrency: 'EUR', mode: 'auto', manualRates: {} } });
    expect(res.status).toBe(200);
    expect((h.config as { reportingCurrency: string }).reportingCurrency).toBe('EUR');
  });
});
