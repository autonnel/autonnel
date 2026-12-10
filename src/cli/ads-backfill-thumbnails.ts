import { runWithRequestDb, disposeRequestDb, getBasePrisma } from '@/lib/db';
import { runWithTenant } from '@/lib/tenant/context';
import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { makeAcquisitionAds } from '@/composition/make-acquisition-ads';
import { createAdsDepsForRequest } from '@/composition/make-ads-deps';
import { getCache } from '@/lib/adapters/cache';
import { withAdsInsightsLock } from './ads-backfill-breakdowns';

const WINDOW_DAYS = 30;

interface ConnectionRow {
  id: string;
  platform: string;
  credentialKind: string;
  status: string;
}

export interface ThumbnailBackfillDeps {
  listConnections(): Promise<ConnectionRow[]>;
  storageConfigured(): Promise<boolean>;
  refreshAndTransfer(connectionId: string, windowDays: number): Promise<{ uploaded: number; failed: number; skipped: number }>;
  write(line: string): void;
}

export function parseConnectionFlag(args: string[]): string | null {
  const i = args.indexOf('--connection');
  if (i === -1) return null;
  const id = args[i + 1];
  if (!id || id.startsWith('--')) throw new Error('--connection needs a connection id');
  return id;
}

export async function runAdsBackfillThumbnails(deps: ThumbnailBackfillDeps, args: string[]): Promise<{ failed: boolean; matched: boolean }> {
  const only = parseConnectionFlag(args);
  const connections = (await deps.listConnections()).filter(
    (c) => c.platform === 'META' && c.credentialKind === 'OAUTH' && c.status === 'ACTIVE' && (only === null || c.id === only),
  );
  if (connections.length === 0) return { failed: false, matched: false };
  if (!(await deps.storageConfigured())) {
    deps.write('storage not configured; nothing to do');
    return { failed: false, matched: true };
  }
  let failed = false;
  for (const c of connections) {
    try {
      const r = await deps.refreshAndTransfer(c.id, WINDOW_DAYS);
      deps.write(`${c.id} uploaded=${r.uploaded} failed=${r.failed}`);
      if (r.failed > 0) failed = true;
    } catch (err) {
      failed = true;
      deps.write(`${c.id} error=${(err as Error).message}`);
    }
  }
  return { failed, matched: true };
}

export async function runAdsBackfillThumbnailsCli(args: string[]): Promise<void> {
  try {
    parseConnectionFlag(args);
    const run = await withAdsInsightsLock(getCache(), () => backfillAllTenants(args));
    if (!run.locked) {
      process.stderr.write('The hourly ads.insights sync (or a manual refresh) is running; try again when it has finished.\n');
      process.exit(1);
    }
    // Keep-alive sockets from the uploads would hold the process open after the work is done.
    await new Promise<void>((resolve) => process.stdout.write('', () => resolve()));
    process.exit(run.value ? 1 : 0);
  } catch (err) {
    process.stderr.write(`Error: ${(err as Error).message}\n`);
    process.exit(1);
  }
}

async function backfillAllTenants(args: string[]): Promise<boolean> {
  const { transferThumbnails } = await import('@/modules/acquisition-ads/application/transfer-thumbnails');
  const tenants = await getBasePrisma().adAccountConnection.findMany({ distinct: ['tenantId'], select: { tenantId: true } });
  let failed = false;
  let matched = false;
  for (const { tenantId } of tenants) {
    process.stdout.write(`tenant ${tenantId}\n`);
    const res = await runWithRequestDb(() =>
      runWithTenant(tenantId, async () => {
        try {
          const ads = await makeAcquisitionAds(await createAdsDepsForRequest());
          const prisma = getTenantPrisma() as unknown as { adAccountConnection: { findMany(args: object): Promise<ConnectionRow[]> } };
          return await runAdsBackfillThumbnails(
            {
              listConnections: () => prisma.adAccountConnection.findMany({ where: { credentialKind: 'OAUTH' } }),
              storageConfigured: async () => (await ads.syncInsights.thumbnailDeps()).uploadThumbnail !== null,
              refreshAndTransfer: async (connectionId, windowDays) => {
                const spent = await ads.syncInsights.refreshCreatives(connectionId, windowDays);
                return transferThumbnails(await ads.syncInsights.thumbnailDeps(), spent, { budgetMs: Infinity, max: Infinity });
              },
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
    matched ||= res.matched;
  }
  const only = parseConnectionFlag(args);
  if (only !== null && !matched) {
    process.stderr.write(`no matching connection: ${only}\n`);
    return true;
  }
  if (tenants.length === 0) process.stdout.write('No ad connections found.\n');
  return failed;
}
