import { getBasePrisma, sharedFlight } from '@/lib/db';
import { clickIdVisitorClause } from '@/lib/dashboard/funnel-stats-queries';

export const PAGE_SESSIONS_CACHE_TTL_MS = 5 * 60_000;
const CACHE_MAX = 200;
const DAY_MS = 86_400_000;

export interface PageSessions {
  visits: number;
  adVisits: number;
  lastVisitAt: Date | null;
}

// Source: page_engagement, one row per visitor session and page (so counts are sessions), read through
// its (tenantId, occurredAt) or (tenantId, pageId, occurredAt) index and grouped by page in one query.
// A session counts as an ad visit when its visitor landed with an ad click id from a non-datacenter
// network (the analytics click-id rule); each distinct visitor is checked once through the
// (tenantId, visitorId, occurredAt) index of user_activity_events.
function sessionsSql(byPage: boolean): string {
  return `WITH s AS MATERIALIZED (
      SELECT pe."pageId", pe."visitorId", pe."occurredAt" FROM "page_engagement" pe
       WHERE pe."tenantId" = $1 AND pe."occurredAt" >= $2${byPage ? ' AND pe."pageId" = ANY($3::text[])' : ''}
    ), ad AS MATERIALIZED (
      SELECT v."visitorId" FROM (SELECT DISTINCT "visitorId" FROM s) v
       WHERE TRUE${clickIdVisitorClause(true, 'v."visitorId"')}
    )
    SELECT s."pageId" AS "pageId", count(*)::int AS "visits", count(ad."visitorId")::int AS "adVisits",
      max(s."occurredAt") AS "lastVisitAt"
    FROM s LEFT JOIN ad ON ad."visitorId" = s."visitorId"
    GROUP BY s."pageId"`;
}

async function querySessions(tenantId: string, since: Date, pageIds?: string[]): Promise<Map<string, PageSessions>> {
  const params: unknown[] = pageIds ? [tenantId, since, pageIds] : [tenantId, since];
  const rows = (await (getBasePrisma() as any).$queryRawUnsafe(sessionsSql(!!pageIds), ...params)) as Array<{
    pageId: string;
    visits: number;
    adVisits: number;
    lastVisitAt?: Date | string | null;
  }>;
  return new Map(
    rows.map((r) => [
      r.pageId,
      { visits: Number(r.visits), adVisits: Number(r.adVisits), lastVisitAt: r.lastVisitAt ? new Date(r.lastVisitAt) : null },
    ]),
  );
}

export async function countPageSessions(tenantId: string, pageIds: string[], since: Date): Promise<Map<string, PageSessions>> {
  if (pageIds.length === 0) return new Map();
  return querySessions(tenantId, since, pageIds);
}

// Sessions of every page of the tenant over the last `days`, shared by collection watches and agent
// calls for a few minutes (per isolate; the adOnly filter reads the same counts). Only settled results
// are kept across requests: see `sharedFlight`.
const cache = new Map<string, { at: number; value: Map<string, PageSessions> }>();

export function clearPageSessionsCache(): void {
  cache.clear();
}

export async function tenantPageSessions(tenantId: string, days: number, now = Date.now()): Promise<Map<string, PageSessions>> {
  const key = `${tenantId}:${days}`;
  const hit = cache.get(key);
  if (hit && now - hit.at < PAGE_SESSIONS_CACHE_TTL_MS) return hit.value;
  const value = await sharedFlight(`page-sessions:${key}`, () => querySessions(tenantId, new Date(now - days * DAY_MS)));
  cache.delete(key);
  while (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
  cache.set(key, { at: now, value });
  return value;
}
