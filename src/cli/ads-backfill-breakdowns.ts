import { runWithRequestDb, disposeRequestDb, getBasePrisma } from '@/lib/db';
import { runWithTenant } from '@/lib/tenant/context';
import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { makeAcquisitionAds } from '@/composition/make-acquisition-ads';
import { createAdsDepsForRequest } from '@/composition/make-ads-deps';
import { getCache, type CacheAdapter } from '@/lib/adapters/cache';
import { CRON_JOBS } from '@/lib/cron/catalog';
import { cronLockKey } from '@/lib/cron/run-sweep';
import { SYNC_WINDOW_DAYS } from '@/modules/acquisition-ads/application/sync-ad-insights.service';

const DEFAULT_DAYS = 90;
const MAX_DAYS = 400;
const PLATFORMS = new Set(['META', 'TIKTOK']);

type Status = 'OK' | 'FAILED' | 'SKIPPED';

interface BreakdownResult {
  connectionId: string;
  hourly: Status;
  country: Status;
  error?: string;
  chunkErrors?: Array<{ start: string; end: string; error: string }>;
}

const SWEEP = 'ads.insights';
const SWEEP_LOCK_TTL_SECONDS = CRON_JOBS.find((j) => j.name === SWEEP)?.lockTtlSeconds ?? 3600;

// Shares the hourly sweep's lock so the two never write the same breakdown keys at once.
export async function withAdsInsightsLock<T>(
  cache: Pick<CacheAdapter, 'acquireLock' | 'releaseLock'>,
  fn: () => Promise<T>,
): Promise<{ locked: false } | { locked: true; value: T }> {
  const key = cronLockKey(SWEEP);
  if (!(await cache.acquireLock(key, SWEEP_LOCK_TTL_SECONDS))) return { locked: false };
  try {
    return { locked: true, value: await fn() };
  } finally {
    await cache.releaseLock(key);
  }
}

interface ConnectionRow {
  id: string;
  platform: string;
  credentialKind: string;
  status: string;
}

export interface BackfillDeps {
  listConnections(): Promise<ConnectionRow[]>;
  syncBreakdowns(input: { connectionId: string; windowDays: number }): Promise<BreakdownResult>;
  write(line: string): void;
}

export function parseBackfillDays(args: string[]): number {
  const i = args.indexOf('--days');
  if (i === -1) return DEFAULT_DAYS;
  const raw = args[i + 1];
  const n = raw !== undefined && /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(n) || n < 1 || n > MAX_DAYS) {
    throw new Error(`--days must be an integer between 1 and ${MAX_DAYS}`);
  }
  return n;
}

function tally(results: BreakdownResult[], key: 'hourly' | 'country'): string {
  const count = (s: Status) => results.filter((r) => r[key] === s).length;
  return `${key} ok ${count('OK')} failed ${count('FAILED')} skipped ${count('SKIPPED')}`;
}

export async function runAdsBackfillBreakdowns(deps: BackfillDeps, args: string[]): Promise<{ failed: boolean }> {
  const windowDays = parseBackfillDays(args);
  const connections = (await deps.listConnections()).filter(
    (c) => c.credentialKind === 'OAUTH' && c.status === 'ACTIVE' && PLATFORMS.has(c.platform),
  );
  const results: BreakdownResult[] = [];
  for (const c of connections) {
    let result: BreakdownResult;
    try {
      result = await deps.syncBreakdowns({ connectionId: c.id, windowDays });
    } catch (err) {
      result = { connectionId: c.id, hourly: 'FAILED', country: 'FAILED', error: (err as Error).message };
    }
    results.push(result);
    const suffix = result.error ? ` error=${result.error}` : '';
    deps.write(`${c.platform} ${c.id}: hourly=${result.hourly} country=${result.country}${suffix}`);
    for (const chunk of result.chunkErrors ?? []) deps.write(`  chunk ${chunk.start}..${chunk.end}: ${chunk.error}`);
  }
  deps.write(`connections ${results.length}, ${tally(results, 'hourly')}, ${tally(results, 'country')}`);
  return { failed: results.some((r) => r.hourly === 'FAILED' || r.country === 'FAILED') };
}

export async function runAdsBackfillBreakdownsCli(args: string[]): Promise<void> {
  try {
    parseBackfillDays(args);
    process.stdout.write(`The last ${SYNC_WINDOW_DAYS} days are left to the hourly sync.\n`);
    const run = await withAdsInsightsLock(getCache(), () => backfillAllTenants(args));
    if (!run.locked) {
      process.stderr.write('The hourly ads.insights sync (or a manual refresh) is running; try again when it has finished.\n');
      process.exit(1);
    }
    if (run.value) process.exit(1);
  } catch (err) {
    process.stderr.write(`Error: ${(err as Error).message}\n`);
    process.exit(1);
  }
}

async function backfillAllTenants(args: string[]): Promise<boolean> {
  const tenants = await getBasePrisma().adAccountConnection.findMany({ distinct: ['tenantId'], select: { tenantId: true } });
  let failed = false;
  for (const { tenantId } of tenants) {
    process.stdout.write(`tenant ${tenantId}\n`);
    const res = await runWithRequestDb(() =>
      runWithTenant(tenantId, async () => {
        try {
          const ads = await makeAcquisitionAds(await createAdsDepsForRequest());
          const prisma = getTenantPrisma() as unknown as { adAccountConnection: { findMany(args: object): Promise<ConnectionRow[]> } };
          return await runAdsBackfillBreakdowns(
            {
              listConnections: () => prisma.adAccountConnection.findMany({ where: { credentialKind: 'OAUTH' } }),
              syncBreakdowns: (input) => ads.syncInsights.syncBreakdowns({ ...input, skipRecentDays: SYNC_WINDOW_DAYS }),
              write: (line) => process.stdout.write(`${line}\n`),
            },
            args,
          );
        } finally {
          await disposeRequestDb();
        }
      }),
    );
    failed ||= res.failed;
  }
  if (tenants.length === 0) process.stdout.write('No ad connections found.\n');
  return failed;
}
