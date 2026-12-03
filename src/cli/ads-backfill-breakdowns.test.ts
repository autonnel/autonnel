import { describe, it, expect, vi } from 'vitest';
import { parseBackfillDays, runAdsBackfillBreakdowns, withAdsInsightsLock } from './ads-backfill-breakdowns';
import { getMemoryCache } from '@/lib/adapters/cache/memory';

type Status = 'OK' | 'FAILED' | 'SKIPPED';

function setup(results: Record<string, { hourly: Status; country: Status; error?: string; chunkErrors?: Array<{ start: string; end: string; error: string }> }> = {}) {
  const calls: Array<{ connectionId: string; windowDays: number }> = [];
  const lines: string[] = [];
  const rows = [
    { id: 'm1', platform: 'META', credentialKind: 'OAUTH', status: 'ACTIVE' },
    { id: 't1', platform: 'TIKTOK', credentialKind: 'OAUTH', status: 'ACTIVE' },
    { id: 'tok', platform: 'META', credentialKind: 'TOKEN', status: 'ACTIVE' },
    { id: 'off', platform: 'META', credentialKind: 'OAUTH', status: 'REVOKED' },
    { id: 'g1', platform: 'GOOGLE', credentialKind: 'OAUTH', status: 'ACTIVE' },
  ];
  const deps = {
    listConnections: async () => rows,
    syncBreakdowns: async (input: { connectionId: string; windowDays: number }) => {
      calls.push(input);
      return { connectionId: input.connectionId, ...(results[input.connectionId] ?? { hourly: 'OK', country: 'OK' }) };
    },
    write: (line: string) => lines.push(line),
  };
  return { calls, lines, deps };
}

describe('parseBackfillDays', () => {
  it('defaults to 90', () => expect(parseBackfillDays([])).toBe(90));
  it('reads --days', () => expect(parseBackfillDays(['--days', '30'])).toBe(30));
  it('rejects zero, junk and over 400', () => {
    expect(() => parseBackfillDays(['--days', '0'])).toThrow();
    expect(() => parseBackfillDays(['--days', 'abc'])).toThrow();
    expect(() => parseBackfillDays(['--days', '401'])).toThrow();
    expect(() => parseBackfillDays(['--days'])).toThrow();
  });
});

describe('runAdsBackfillBreakdowns', () => {
  it('syncs active OAuth META and TIKTOK connections one by one with 90 days', async () => {
    const { calls, deps } = setup();
    const res = await runAdsBackfillBreakdowns(deps, []);
    expect(calls).toEqual([{ connectionId: 'm1', windowDays: 90 }, { connectionId: 't1', windowDays: 90 }]);
    expect(res.failed).toBe(false);
  });

  it('passes --days through', async () => {
    const { calls, deps } = setup();
    await runAdsBackfillBreakdowns(deps, ['--days', '30']);
    expect(calls.every((c) => c.windowDays === 30)).toBe(true);
  });

  it('prints a line per connection, the error, and a summary; flags failures', async () => {
    const { lines, deps } = setup({ m1: { hourly: 'FAILED', country: 'OK', error: 'boom' }, t1: { hourly: 'SKIPPED', country: 'OK' } });
    const res = await runAdsBackfillBreakdowns(deps, []);
    expect(res.failed).toBe(true);
    expect(lines[0]).toContain('m1');
    expect(lines[0]).toContain('hourly=FAILED');
    expect(lines[0]).toContain('boom');
    expect(lines[1]).toContain('hourly=SKIPPED');
    expect(lines[lines.length - 1]).toBe('connections 2, hourly ok 0 failed 1 skipped 1, country ok 2 failed 0 skipped 0');
  });

  it('keeps going when one call throws and counts it as failed', async () => {
    const { lines, deps } = setup();
    deps.syncBreakdowns = async (input) => {
      if (input.connectionId === 'm1') throw new Error('kaput');
      return { connectionId: input.connectionId, hourly: 'OK' as const, country: 'OK' as const };
    };
    const res = await runAdsBackfillBreakdowns(deps, []);
    expect(res.failed).toBe(true);
    expect(lines.join('\n')).toContain('kaput');
    expect(lines[lines.length - 1]).toContain('hourly ok 1 failed 1');
  });
});

describe('runAdsBackfillBreakdowns chunk errors', () => {
  it('prints every failed chunk of a connection', async () => {
    const { lines, deps } = setup({
      m1: {
        hourly: 'OK',
        country: 'FAILED',
        error: 'country: hit the page cap',
        chunkErrors: [
          { start: '2026-09-01', end: '2026-09-07', error: 'country: hit the page cap' },
          { start: '2026-08-25', end: '2026-08-31', error: 'country: rate limited' },
        ],
      },
    });
    const res = await runAdsBackfillBreakdowns(deps, []);
    expect(res.failed).toBe(true);
    expect(lines).toContain('  chunk 2026-09-01..2026-09-07: country: hit the page cap');
    expect(lines).toContain('  chunk 2026-08-25..2026-08-31: country: rate limited');
  });
});

describe('withAdsInsightsLock', () => {
  it('takes the ads.insights cron lock for the run and releases it', async () => {
    const cache = getMemoryCache();
    await cache.releaseLock('cron:lock:ads.insights');
    let heldInside = false;
    const res = await withAdsInsightsLock(cache, async () => {
      heldInside = !(await cache.acquireLock('cron:lock:ads.insights', 60));
      return 7;
    });
    expect(res).toEqual({ locked: true, value: 7 });
    expect(heldInside).toBe(true);
    expect(await cache.acquireLock('cron:lock:ads.insights', 60)).toBe(true);
    await cache.releaseLock('cron:lock:ads.insights');
  });

  it('refuses to run while the sweep holds the lock', async () => {
    const cache = getMemoryCache();
    expect(await cache.acquireLock('cron:lock:ads.insights', 60)).toBe(true);
    const fn = vi.fn(async () => 1);
    expect(await withAdsInsightsLock(cache, fn)).toEqual({ locked: false });
    expect(fn).not.toHaveBeenCalled();
    await cache.releaseLock('cron:lock:ads.insights');
  });

  it('releases the lock when the run throws', async () => {
    const cache = getMemoryCache();
    await expect(withAdsInsightsLock(cache, async () => { throw new Error('x'); })).rejects.toThrow('x');
    expect(await cache.acquireLock('cron:lock:ads.insights', 60)).toBe(true);
    await cache.releaseLock('cron:lock:ads.insights');
  });
});
