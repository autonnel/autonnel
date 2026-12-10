import { describe, it, expect } from 'vitest';
import { parseConnectionFlag, runAdsBackfillThumbnails } from './ads-backfill-thumbnails';
import { withAdsInsightsLock } from './ads-backfill-breakdowns';
import { getMemoryCache } from '@/lib/adapters/cache/memory';

function setup(opts: { storage?: boolean; results?: Record<string, { uploaded: number; failed: number } | Error> } = {}) {
  const calls: Array<{ id: string; days: number }> = [];
  const lines: string[] = [];
  const rows = [
    { id: 'm1', platform: 'META', credentialKind: 'OAUTH', status: 'ACTIVE' },
    { id: 'm2', platform: 'META', credentialKind: 'OAUTH', status: 'ACTIVE' },
    { id: 'tok', platform: 'META', credentialKind: 'TOKEN', status: 'ACTIVE' },
    { id: 'off', platform: 'META', credentialKind: 'OAUTH', status: 'REVOKED' },
    { id: 't1', platform: 'TIKTOK', credentialKind: 'OAUTH', status: 'ACTIVE' },
  ];
  const deps = {
    listConnections: async () => rows,
    storageConfigured: async () => opts.storage ?? true,
    refreshAndTransfer: async (id: string, days: number) => {
      calls.push({ id, days });
      const r = opts.results?.[id] ?? { uploaded: 2, failed: 0 };
      if (r instanceof Error) throw r;
      return { ...r, skipped: 0 };
    },
    write: (line: string) => lines.push(line),
  };
  return { calls, lines, deps };
}

describe('runAdsBackfillThumbnails', () => {
  it('processes only active OAuth META connections over 30 days', async () => {
    const { calls, lines, deps } = setup();
    const res = await runAdsBackfillThumbnails(deps, []);
    expect(calls).toEqual([{ id: 'm1', days: 30 }, { id: 'm2', days: 30 }]);
    expect(lines).toEqual(['m1 uploaded=2 failed=0', 'm2 uploaded=2 failed=0']);
    expect(res.failed).toBe(false);
  });

  it('--connection limits to one connection', async () => {
    const { calls, deps } = setup();
    await runAdsBackfillThumbnails(deps, ['--connection', 'm2']);
    expect(calls.map((c) => c.id)).toEqual(['m2']);
  });

  it('reports no match for an unknown --connection id', async () => {
    const { calls, deps } = setup();
    const res = await runAdsBackfillThumbnails(deps, ['--connection', 'nope']);
    expect(calls).toEqual([]);
    expect(res.matched).toBe(false);
  });

  it('flags failed uploads', async () => {
    const { lines, deps } = setup({ results: { m1: { uploaded: 1, failed: 3 } } });
    const res = await runAdsBackfillThumbnails(deps, []);
    expect(lines[0]).toBe('m1 uploaded=1 failed=3');
    expect(res.failed).toBe(true);
  });

  it('prints error for a thrown connection, keeps going and fails', async () => {
    const { lines, calls, deps } = setup({ results: { m1: new Error('boom') } });
    const res = await runAdsBackfillThumbnails(deps, []);
    expect(lines[0]).toBe('m1 error=boom');
    expect(calls.map((c) => c.id)).toEqual(['m1', 'm2']);
    expect(res.failed).toBe(true);
  });

  it('does nothing and succeeds when storage is not configured', async () => {
    const { calls, lines, deps } = setup({ storage: false });
    const res = await runAdsBackfillThumbnails(deps, []);
    expect(calls).toEqual([]);
    expect(lines).toEqual(['storage not configured; nothing to do']);
    expect(res.failed).toBe(false);
  });
});

describe('parseConnectionFlag', () => {
  it('reads the id and rejects a missing value', () => {
    expect(parseConnectionFlag([])).toBeNull();
    expect(parseConnectionFlag(['--connection', 'x'])).toBe('x');
    expect(() => parseConnectionFlag(['--connection'])).toThrow();
  });
});

describe('lock', () => {
  it('refuses to start when the lock is held', async () => {
    const cache = getMemoryCache();
    const first = await withAdsInsightsLock(cache, async () => withAdsInsightsLock(cache, async () => 1));
    expect(first).toMatchObject({ locked: true, value: { locked: false } });
  });
});
