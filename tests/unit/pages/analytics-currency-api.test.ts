import { describe, it, expect, vi, beforeEach } from 'vitest';
import { runWithContext } from '@/modules/identity/infra/als-tenant-context';
import { PermissionSet } from '@/modules/identity/domain/permission-set';
import { toFeatureKey } from '@/modules/identity/domain/feature-key';
import { toTenantId } from '@/modules/shared-kernel/tenant-id';

const { getSettings, saveSettings } = vi.hoisted(() => ({ getSettings: vi.fn(), saveSettings: vi.fn() }));

vi.mock('@/lib/currency/settings', async (orig) => ({
  ...(await orig<typeof import('@/lib/currency/settings')>()),
  getCurrencySettings: getSettings,
  saveCurrencySettings: saveSettings,
}));
vi.mock('@/lib/currency/rates', () => ({
  currenciesInUse: vi.fn(async () => []),
  rateInfo: vi.fn(async () => null),
  refreshAutoRates: vi.fn(async () => 0),
}));

import { PUT } from '@/pages/api/analytics/currency';

const TENANT = toTenantId('default');

function put(settings: unknown): Promise<Response> {
  const request = new Request('http://x/api/analytics/currency', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ settings }),
  });
  const principal = { kind: 'user' as const, userId: 'u1', tenantId: TENANT, permissions: PermissionSet.of([toFeatureKey('SETTINGS_CURRENCY')]) };
  return runWithContext({ tenantId: TENANT, principal }, async () => (PUT as any)({ request, params: {}, locals: {} }));
}

beforeEach(() => {
  vi.clearAllMocks();
  getSettings.mockResolvedValue({ reportingCurrency: 'USD', mode: 'manual', manualRates: { EUR: 1.1 } });
});

describe('PUT /api/analytics/currency manual rates', () => {
  it('clears stored manual rates when auto mode changes the reporting currency', async () => {
    const res = await put({ reportingCurrency: 'EUR', mode: 'auto', manualRates: { EUR: 1.1 } });
    expect(res.status).toBe(200);
    expect(saveSettings).toHaveBeenCalledWith({ reportingCurrency: 'EUR', mode: 'auto', manualRates: {} });
  });

  it('keeps rates as sent in manual mode with a changed reporting currency', async () => {
    const res = await put({ reportingCurrency: 'EUR', mode: 'manual', manualRates: { USD: 0.9 } });
    expect(res.status).toBe(200);
    expect(saveSettings).toHaveBeenCalledWith({ reportingCurrency: 'EUR', mode: 'manual', manualRates: { USD: 0.9 } });
  });
});
