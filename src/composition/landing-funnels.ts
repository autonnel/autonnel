import { notCrawlerAsnSql } from '@/lib/analytics/crawler-asn';

export const LANDING_LOOKBACK_DAYS = 90;

export type RawQuery = <T>(sql: string, ...params: unknown[]) => Promise<T>;

const pathKey = (expr: string): string => `lower(trim(both '/' from ${expr}))`;

// A page swapped in place (cloaking) is recorded under its own funnel while the URL still names the
// page the ad points at. When the URL names another page that is not a step of the recorded funnel,
// the visit counts for the one funnel that has that page, or for none when several do.
// A path the page stopped using before its current slug was first visited is its old address, whose
// slug another page may have taken since: such visits stay with the recorded funnel.
// People outrank crawlers: platforms re-open every ad link and often outnumber the first clicks.
const LANDING_FUNNELS_SQL = `
  WITH visits AS (
    SELECT substring(e."url" from '[?&]ad_id=([^&#]+)') AS "adId", e."funnelId", coalesce(e."pageId", '') AS "pageId",
           coalesce(${pathKey(`substring(e."url" from '^https?://[^/?#]+([^?#]*)')`)}, '') AS "path",
           e."visitorId", bool_or(${notCrawlerAsnSql('e."asn"')}) AS "person",
           min(e."occurredAt") AS "firstAt", max(e."occurredAt") AS "lastAt"
      FROM "user_activity_events" e
     WHERE e."tenantId" = $1 AND e."kind" = 'page_view' AND e."funnelId" IS NOT NULL
       AND e."occurredAt" >= now() - make_interval(days => $2)
       AND e."url" ~ '[?&]ad_id=[^&#{]'
     GROUP BY 1, 2, 3, 4, 5
  ), steps AS (
    SELECT DISTINCT f."id" AS "funnelId", s->>'pageId' AS "pageId"
      FROM "funnels" f CROSS JOIN LATERAL jsonb_array_elements(f."steps") s
     WHERE f."tenantId" = $1
  ), named AS (
    SELECT p."id" AS "pageId", ${pathKey('p."slug"')} AS "path" FROM "pages" p WHERE p."tenantId" = $1
  ), own_address AS (
    SELECT v."pageId", min(v."firstAt") AS "since"
      FROM visits v JOIN named n ON n."pageId" = v."pageId" AND n."path" = v."path"
     GROUP BY 1
  ), candidates AS (
    SELECT l."funnelId", l."pageId", l."path", n."pageId" AS "namedPageId", s."funnelId" AS "namedFunnelId",
           coalesce(l."lastAt" < o."since", false) AS "renamed"
      FROM (SELECT "funnelId", "pageId", "path", max("lastAt") AS "lastAt" FROM visits GROUP BY 1, 2, 3) l
      LEFT JOIN own_address o ON o."pageId" = l."pageId"
      LEFT JOIN named n ON n."path" = l."path"
      LEFT JOIN steps s ON s."pageId" = n."pageId"
  ), landings AS (
    SELECT c."funnelId", c."pageId", c."path",
           CASE WHEN count(c."namedPageId") = 0
                  OR bool_or(c."renamed" OR coalesce(c."namedPageId" = c."pageId", false) OR coalesce(c."namedFunnelId" = c."funnelId", false))
                THEN c."funnelId"
                WHEN count(DISTINCT c."namedFunnelId") = 1 THEN min(c."namedFunnelId")
           END AS "target"
      FROM candidates c
     GROUP BY 1, 2, 3
  )
  SELECT DISTINCT ON (t."adId") t."adId", t."funnelId"
    FROM (
      SELECT v."adId", l."target" AS "funnelId",
             COUNT(DISTINCT v."visitorId") FILTER (WHERE v."person") AS "people",
             COUNT(DISTINCT v."visitorId") AS "visitors"
        FROM visits v
        JOIN landings l ON l."funnelId" = v."funnelId"
         AND l."pageId" = v."pageId" AND l."path" = v."path"
        JOIN "funnels" f ON f."id" = l."target" AND f."tenantId" = $1
       GROUP BY 1, 2
    ) t
   ORDER BY t."adId", t."people" DESC, t."visitors" DESC, t."funnelId"`;

// For each ad_id seen in landing URLs, the funnel its visitors reached; ties go to the lowest
// funnel id so repeated syncs agree.
export async function queryLandingFunnelsByAdId(raw: RawQuery, tenantId: string): Promise<Map<string, string>> {
  const rows = await raw<Array<{ adId: string; funnelId: string }>>(LANDING_FUNNELS_SQL, tenantId, LANDING_LOOKBACK_DAYS);
  return new Map(rows.map((r) => [String(r.adId), String(r.funnelId)]));
}
