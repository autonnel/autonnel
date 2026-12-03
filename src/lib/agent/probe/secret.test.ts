import { beforeEach, describe, expect, it, vi } from 'vitest';

// Audit rows are covered by the *.audit tests; here they would only hit the dummy test database.
vi.mock('@/lib/audit/record', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audit/record')>()),
  recordAudit: () => undefined,
}));

const store = vi.hoisted(() => new Map<string, unknown>());

vi.mock('@/lib/config/get-config', () => ({
  getConfig: async (key: string) => store.get(key),
  setConfig: async (key: string, value: unknown) => {
    store.set(key, value);
  },
}));

import { getProbeSecret, readProbeSecret, rotateProbeSecret } from './secret';

beforeEach(() => store.clear());

describe('probe secret', () => {
  it('is absent until first use, then created once and stored encrypted', async () => {
    expect(await readProbeSecret()).toBeNull();
    const first = await getProbeSecret();
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    const stored = store.get('agent.probe_secret');
    expect(typeof stored).toBe('string');
    expect(stored).not.toContain(first);
    expect(await getProbeSecret()).toBe(first);
    expect(await readProbeSecret()).toBe(first);
  });

  it('rotates to a new value', async () => {
    const first = await getProbeSecret();
    const next = await rotateProbeSecret();
    expect(next).toMatch(/^[0-9a-f]{64}$/);
    expect(next).not.toBe(first);
    expect(await getProbeSecret()).toBe(next);
  });

  it('reads an unreadable stored value as absent', async () => {
    store.set('agent.probe_secret', 'enc:v1:broken');
    expect(await readProbeSecret()).toBeNull();
  });
});
