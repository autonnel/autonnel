import { describe, it, expect, vi } from 'vitest';
import { runAdInsightsSweep } from './run-ad-insights-sweep';
import { BACKFILL_DAYS } from '@/modules/acquisition-ads/application/sync-ad-insights.service';

function ads(rediscover: () => Promise<{ grants: number; failedGrants: number; newConnectionIds: string[] }>) {
  const calls: string[] = [];
  return {
    calls,
    ads: {
      rediscoverAccounts: { rediscover },
      syncInsights: {
        syncConnection: vi.fn(async ({ connectionId, windowDays, breakdowns }: { connectionId: string; windowDays: number; breakdowns?: boolean }) => {
          calls.push(`backfill:${connectionId}:${windowDays}:${breakdowns}`);
          return { status: 'OK' };
        }),
        syncAll: vi.fn(async () => {
          calls.push('syncAll');
          return { connections: 3, ok: 3, failed: 0, skipped: 0 };
        }),
      },
    },
  };
}

describe('runAdInsightsSweep', () => {
  it('backfills rediscovered accounts before the regular sync', async () => {
    const { ads: a, calls } = ads(async () => ({ grants: 1, failedGrants: 0, newConnectionIds: ['n1', 'n2'] }));
    const result = await runAdInsightsSweep(a);
    expect(calls).toEqual([`backfill:n1:${BACKFILL_DAYS}:false`, `backfill:n2:${BACKFILL_DAYS}:false`, 'syncAll']);
    expect(result).toEqual({ connections: 3, ok: 3, failed: 0, skipped: 0, newAccounts: 2 });
  });

  it('still syncs known accounts when rediscovery throws', async () => {
    const { ads: a, calls } = ads(async () => { throw new Error('db down'); });
    const result = await runAdInsightsSweep(a);
    expect(calls).toEqual(['syncAll']);
    expect(result.newAccounts).toBe(0);
  });
});
