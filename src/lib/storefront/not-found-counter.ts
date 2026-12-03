import { disposeRequestDb, getBasePrisma, runWithRequestDb } from '@/lib/db';
import { isCrawlerAsn } from '@/lib/analytics/crawler-asn';
import { customerPath } from '@/lib/agent/probe/storefront';
import { requestAsn } from '@/lib/geo/request-asn';
import { createLogger } from '@/lib/logger';
import { tryGetTenantId } from '@/lib/tenant/context';

const log = createLogger('StorefrontNotFound');

const HOUR_MS = 3_600_000;
const MAX_PATH = 300;
const MAX_QUERY = 500;

export const AD_CLICK_ID_PARAMS = ['fbclid', 'gclid', 'gbraid', 'wbraid', 'ttclid', 'msclkid'] as const;
const AD_CAMPAIGN_PARAMS = ['utm_source', 'campaign_id', 'ad_id'];
const CLICK_IDS = new Set<string>(AD_CLICK_ID_PARAMS);
const AD_PARAMS = new Set<string>([...AD_CLICK_ID_PARAMS, ...AD_CAMPAIGN_PARAMS]);
export const NOT_FOUND_BUCKET_CAP = 200;
export const OVERFLOW_PATH = '(other)';

export interface NotFoundHit {
  host: string;
  path: string;
  adHit: boolean;
  crawler: boolean;
  sampleQuery: string | null;
}

export interface NotFoundRow {
  host: string;
  path: string;
  hits: number;
  adHits: number;
  crawlerAdHits: number;
  lastSeenAt: string;
  sampleQuery: string | null;
}

// Scanner probes and file requests are noise: any dot-segment (.env, .git), wp-* segments,
// cgi-bin, and a last segment with an extension other than .html.
function isNoisePath(path: string): boolean {
  if (path.length > MAX_PATH) return true;
  const segments = path.split('/').filter(Boolean);
  if (segments.some((s) => s.startsWith('.') || /^wp-/i.test(s) || /\.php$/i.test(s))) return true;
  if (/^cgi-bin/i.test(segments[0] ?? '')) return true;
  const ext = /\.([^./]+)$/.exec(segments[segments.length - 1] ?? '')?.[1];
  return ext !== undefined && ext.toLowerCase() !== 'html';
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

// One row per page however the link was typed: decoded, lowercased, no empty or trailing segments.
export function normalizePath(path: string): string {
  const segments = path.split('/').map(decodeSegment).join('/').toLowerCase().split('/').filter(Boolean);
  return `/${segments.join('/')}`;
}

export function maskQuery(params: URLSearchParams): string | null {
  const masked = new URLSearchParams();
  for (const [k, v] of params) masked.append(k, CLICK_IDS.has(k.toLowerCase()) || v.includes('@') ? '***' : v);
  const out = masked.toString();
  return out ? out.slice(0, MAX_QUERY) : null;
}

export function classifyNotFound(request: Request, url: URL, host: string): NotFoundHit | null {
  const path = normalizePath(customerPath(url));
  if (isNoisePath(path)) return null;
  const params = url.searchParams;
  return {
    host,
    path,
    adHit: [...params.keys()].some((k) => AD_PARAMS.has(k.toLowerCase())),
    crawler: isCrawlerAsn(requestAsn(request)),
    sampleQuery: maskQuery(params),
  };
}

export function hourStartOf(date: Date): Date {
  return new Date(Math.floor(date.getTime() / HOUR_MS) * HOUR_MS);
}

// A non-ad hit on a path the bucket has not seen yet goes to the (other) row once the host-hour
// already holds NOT_FOUND_BUCKET_CAP paths, so random-path scanners cannot grow the table. Ad hits
// always get their own row. The bucket count reads at most CAP rows through the unique index.
const UPSERT_SQL = `INSERT INTO "storefront_not_found" AS t
    ("id", "tenantId", "hourStart", "host", "path", "hits", "adHits", "crawlerAdHits", "lastSeenAt", "sampleQuery")
  SELECT $1, $2, $3, $4,
    CASE WHEN $6::int + $7::int > 0
      OR EXISTS (SELECT 1 FROM "storefront_not_found" e
        WHERE e."tenantId" = $2 AND e."hourStart" = $3 AND e."host" = $4 AND e."path" = $5)
      OR (SELECT count(*) FROM (SELECT 1 FROM "storefront_not_found" b
        WHERE b."tenantId" = $2 AND b."hourStart" = $3 AND b."host" = $4 AND b."path" <> '${OVERFLOW_PATH}'
        LIMIT ${NOT_FOUND_BUCKET_CAP}) c) < ${NOT_FOUND_BUCKET_CAP}
    THEN $5 ELSE '${OVERFLOW_PATH}' END,
    1, $6, $7, $8, $9
  ON CONFLICT ("tenantId", "hourStart", "host", "path") DO UPDATE SET
    "hits" = t."hits" + 1,
    "adHits" = t."adHits" + EXCLUDED."adHits",
    "crawlerAdHits" = t."crawlerAdHits" + EXCLUDED."crawlerAdHits",
    "lastSeenAt" = GREATEST(t."lastSeenAt", EXCLUDED."lastSeenAt"),
    "sampleQuery" = COALESCE(EXCLUDED."sampleQuery", t."sampleQuery")`;

async function upsertNotFoundHit(tenantId: string, hit: NotFoundHit, now: Date): Promise<void> {
  const ad = hit.adHit ? 1 : 0;
  await getBasePrisma().$executeRawUnsafe(
    UPSERT_SQL,
    crypto.randomUUID(),
    tenantId,
    hourStartOf(now),
    hit.host,
    hit.path,
    hit.crawler ? 0 : ad,
    hit.crawler ? ad : 0,
    now,
    hit.sampleQuery,
  );
}

interface CfLocals {
  cfContext?: { waitUntil(p: Promise<unknown>): void };
}

// Runs after the response so a slow or failing write never touches the 404 page. With waitUntil
// (Workers) the request's pool is disposed when the page returns, so the write gets its own
// request-db scope like the storefront step postbacks; without it (Node) it uses the module client.
export function countStorefrontNotFound(
  locals: unknown,
  input: { request: Request; url: URL; host: string; untracked: boolean },
): void {
  if (input.untracked) return;
  const tenantId = tryGetTenantId();
  if (!tenantId) return;
  let hit: NotFoundHit | null;
  try {
    hit = classifyNotFound(input.request, input.url, input.host);
  } catch {
    return;
  }
  if (!hit) return;
  const found = hit;
  const now = new Date();
  const failed = (err: unknown) => log.warn('not-found counter write failed', { host: found.host, path: found.path, error: err });
  const cfContext = (locals as CfLocals)?.cfContext;
  if (!cfContext?.waitUntil) {
    void upsertNotFoundHit(tenantId, found, now).catch(failed);
    return;
  }
  const task = runWithRequestDb(async () => {
    try {
      await upsertNotFoundHit(tenantId, found, now);
    } finally {
      await disposeRequestDb();
    }
  }).catch(failed);
  cfContext.waitUntil(task);
}

// Rows are hourly, so the window is widened to the start of the hour that contains `since`; a path
// is listed only when it was hit at or after `since`.
export async function listNotFoundHits(
  tenantId: string,
  q: { since: Date; adOnly: boolean; host?: string; limit: number },
): Promise<NotFoundRow[]> {
  const params: unknown[] = [tenantId, hourStartOf(q.since), q.since, q.limit];
  let hostClause = '';
  if (q.host) {
    params.push(q.host.trim().toLowerCase());
    hostClause = ` AND "host" = $${params.length}`;
  }
  const sql = `SELECT "host", "path",
      sum("hits")::int AS "hits", sum("adHits")::int AS "adHits", sum("crawlerAdHits")::int AS "crawlerAdHits",
      max("lastSeenAt") AS "lastSeenAt",
      (array_agg("sampleQuery" ORDER BY "lastSeenAt" DESC) FILTER (WHERE "sampleQuery" IS NOT NULL))[1] AS "sampleQuery"
    FROM "storefront_not_found"
    WHERE "tenantId" = $1 AND "hourStart" >= $2${hostClause}
    GROUP BY "host", "path"
    HAVING max("lastSeenAt") >= $3${q.adOnly ? ' AND sum("adHits") + sum("crawlerAdHits") > 0' : ''}
    ORDER BY "adHits" DESC, "crawlerAdHits" DESC, "hits" DESC, "lastSeenAt" DESC
    LIMIT $4`;
  const rows = (await getBasePrisma().$queryRawUnsafe(sql, ...params)) as Array<{
    host: string;
    path: string;
    hits: number | string;
    adHits: number | string;
    crawlerAdHits: number | string;
    lastSeenAt: Date | string;
    sampleQuery: string | null;
  }>;
  return rows.map((r) => ({
    host: r.host,
    path: r.path,
    hits: Number(r.hits),
    adHits: Number(r.adHits),
    crawlerAdHits: Number(r.crawlerAdHits),
    lastSeenAt: new Date(r.lastSeenAt).toISOString(),
    sampleQuery: r.sampleQuery,
  }));
}
