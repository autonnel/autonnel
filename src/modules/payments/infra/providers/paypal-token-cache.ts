import { getCache } from '@/lib/adapters/cache';
import type { PayPalTokenCache } from './paypal-provider.adapter';

// Isolate memory answers warm requests without a KV read; KV shares the token across isolates.
const memory = new Map<string, { token: string; expiresAt: number }>();

export const payPalTokenCache: PayPalTokenCache = {
  async get(key) {
    const hit = memory.get(key);
    if (hit && hit.expiresAt > Date.now()) return hit.token;
    memory.delete(key);
    const stored = await getCache().get<{ token: string; expiresAt: number }>(key);
    if (!stored || stored.expiresAt <= Date.now()) return null;
    memory.set(key, stored);
    return stored.token;
  },
  async set(key, token, ttlSeconds) {
    const entry = { token, expiresAt: Date.now() + ttlSeconds * 1000 };
    memory.set(key, entry);
    await getCache().set(key, entry, ttlSeconds);
  },
  async delete(key) {
    memory.delete(key);
    await getCache().delete(key);
  },
};
