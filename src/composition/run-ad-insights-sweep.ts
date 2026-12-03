import { BACKFILL_DAYS, type SyncSummary } from '@/modules/acquisition-ads/application/sync-ad-insights.service';
import type { RediscoverAdAccountsService } from '@/modules/acquisition-ads/application/rediscover-ad-accounts.service';
import { createLogger } from '@/lib/logger';

const log = createLogger('AdInsightsSweep');

interface AdsForSweep {
  rediscoverAccounts: Pick<RediscoverAdAccountsService, 'rediscover'>;
  syncInsights: {
    syncAll(): Promise<SyncSummary>;
    syncConnection(input: { connectionId: string; windowDays: number; breakdowns?: boolean }): Promise<{ status: string; error?: string }>;
  };
}

// Picks up ad accounts that became visible to a stored grant since it was authorized, backfills
// them like a first connect, then runs the regular window over every connection.
export async function runAdInsightsSweep(ads: AdsForSweep): Promise<SyncSummary & { newAccounts: number }> {
  let newConnectionIds: string[] = [];
  try {
    ({ newConnectionIds } = await ads.rediscoverAccounts.rediscover());
  } catch (err) {
    log.error('ad account rediscovery failed; syncing known accounts only', { error: err });
  }
  for (const connectionId of newConnectionIds) {
    // Daily only: syncAll right below runs the breakdowns for these accounts too.
    const result = await ads.syncInsights.syncConnection({ connectionId, windowDays: BACKFILL_DAYS, breakdowns: false });
    if (result.status === 'FAILED') log.error('backfill failed for a rediscovered account', { connectionId, error: result.error });
  }
  const summary = await ads.syncInsights.syncAll();
  return { ...summary, newAccounts: newConnectionIds.length };
}
