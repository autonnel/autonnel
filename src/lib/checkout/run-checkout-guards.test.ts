import { beforeEach, describe, expect, it, vi } from 'vitest';

const { guards, resolvePreviousOrderUrl } = vi.hoisted(() => ({
  guards: [] as Array<{ pluginName: string; handle: (...args: any[]) => Promise<any> }>,
  resolvePreviousOrderUrl: vi.fn(),
}));

vi.mock('@/lib/plugins/registry', () => ({ getCheckoutGuards: () => guards }));
vi.mock('@/composition/plugin-runtime', () => ({ makePluginRuntime: () => ({}) }));
vi.mock('@/lib/logger', () => ({ createLogger: () => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }) }));
vi.mock('./previous-order-url', () => ({ resolvePreviousOrderUrl }));

import { normalizeGuardEmail, runCheckoutGuards } from './run-checkout-guards';

const input = {
  email: 'a@b.com',
  visitorId: null,
  provider: 'stripe',
  host: 'shop.example',
  funnelId: null,
  amountMinor: 1000,
  currencyCode: 'USD',
  stage: 'submit' as const,
  excludeSaleRef: null,
};

beforeEach(() => {
  guards.length = 0;
  resolvePreviousOrderUrl.mockReset();
});

describe('runCheckoutGuards', () => {
  it('returns null with no guards', async () => {
    expect(await runCheckoutGuards(input)).toBeNull();
  });

  it('returns the first denial and skips later guards', async () => {
    const later = vi.fn(async () => ({ allow: false, code: 'B' }));
    guards.push({ pluginName: 'a', handle: async () => ({ allow: true }) });
    guards.push({ pluginName: 'b', handle: async () => ({ allow: false, code: 'A' }) });
    guards.push({ pluginName: 'c', handle: later });
    expect(await runCheckoutGuards(input)).toEqual({ code: 'A', message: null, previousOrderUrl: null });
    expect(later).not.toHaveBeenCalled();
  });

  it('skips a guard that throws', async () => {
    const next = vi.fn(async () => null);
    guards.push({ pluginName: 'a', handle: async () => { throw new Error('boom'); } });
    guards.push({ pluginName: 'b', handle: next });
    expect(await runCheckoutGuards(input)).toBeNull();
    expect(next).toHaveBeenCalled();
  });

  it('resolves the previous order url and keeps the message', async () => {
    resolvePreviousOrderUrl.mockResolvedValue('https://shop.example/thanks?orderId=S1');
    guards.push({ pluginName: 'a', handle: async () => ({ allow: false, code: 'X', message: 'm', previousSaleRef: 'S1' }) });
    expect(await runCheckoutGuards(input)).toEqual({
      code: 'X',
      message: 'm',
      previousOrderUrl: 'https://shop.example/thanks?orderId=S1',
    });
    expect(resolvePreviousOrderUrl).toHaveBeenCalledWith('S1', 'shop.example');
  });

  it('keeps the denial when the previous order url lookup fails', async () => {
    resolvePreviousOrderUrl.mockRejectedValue(new Error('db down'));
    guards.push({ pluginName: 'a', handle: async () => ({ allow: false, code: 'X', previousSaleRef: 'S1' }) });
    expect(await runCheckoutGuards(input)).toEqual({ code: 'X', message: null, previousOrderUrl: null });
  });
});

describe('normalizeGuardEmail', () => {
  it('normalizes', () => {
    expect(normalizeGuardEmail(' A@B.com ')).toBe('a@b.com');
    expect(normalizeGuardEmail('')).toBeNull();
    expect(normalizeGuardEmail('deferred@express.invalid')).toBeNull();
    expect(normalizeGuardEmail(null)).toBeNull();
  });
});
