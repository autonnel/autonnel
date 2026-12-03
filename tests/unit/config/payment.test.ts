import { describe, it, expect, vi, beforeEach } from 'vitest';

const { kvStore } = vi.hoisted(() => ({ kvStore: new Map<string, unknown>() }));

vi.mock('@/lib/config/get-config', () => ({
  getConfig: vi.fn(async (key: string) => kvStore.get(key) ?? undefined),
}));

import { getPaymentConfigDoc, PAYMENT_KV_KEY } from '@/lib/config/payment';

beforeEach(() => kvStore.clear());

describe('legacy payment config doc', () => {
  it('returns an empty doc when nothing or garbage is stored', async () => {
    expect(await getPaymentConfigDoc()).toEqual({ providers: {} });
    kvStore.set(PAYMENT_KV_KEY, 'nope');
    expect(await getPaymentConfigDoc()).toEqual({ providers: {} });
  });

  it('returns the stored doc', async () => {
    const doc = { providers: { PAYPAL: { id: 'pp', provider: 'PAYPAL', name: 'PP', credentials: 'enc', settings: null, isActive: true, createdAt: '', updatedAt: '' } } };
    kvStore.set(PAYMENT_KV_KEY, doc);
    expect(await getPaymentConfigDoc()).toEqual(doc);
  });
});
