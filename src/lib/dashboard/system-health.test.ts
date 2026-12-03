import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map<string, unknown>();
vi.mock('@/lib/adapters/cache', () => ({
  getCache: () => ({
    get: async (k: string) => store.get(k) ?? null,
    set: async (k: string, v: unknown) => void store.set(k, v),
  }),
}));
vi.mock('@/lib/tenant/context', () => ({ getCurrentTenantId: () => 't1' }));

import { loadSystemHealth } from './system-health';

describe('loadSystemHealth', () => {
  beforeEach(() => store.clear());

  it('reads cron:last keys', async () => {
    store.set('cron:last:email.dispatch', Date.now() - 30 * 60_000);
    const health = await loadSystemHealth();
    expect(health.status).toBe('degraded');
    expect(health.reason).toMatch(/Cron stalled/);
  });

  it('is healthy when a recent cron run exists', async () => {
    store.set('cron:last:email.dispatch', Date.now() - 60_000);
    expect((await loadSystemHealth()).status).toBe('healthy');
  });
});
