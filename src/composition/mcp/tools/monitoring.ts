import { z } from "zod";
import { loadPageMetrics } from "@/composition/analytics/page-metrics";
import { loadFunnelDiagnosis } from "@/composition/analytics/load-funnel-diagnosis";
import { loadAdReconciliation } from "@/lib/dashboard/ads-reconciliation-data";
import { loadSystemHealth } from "@/lib/dashboard/system-health";
import { resolveVisibleFunnels } from "@/lib/policy/visible-funnels";
import { getSiteTimezone } from "@/lib/config/keys";
import { getCache } from "@/lib/adapters/cache";
import { CRON_JOBS } from "@/lib/cron/catalog";
import { convertDateRangeToUtc } from "@/lib/utils";
import { getPrincipal } from "@/modules/identity/published/principal";
import { getTenantPrisma } from "@/modules/platform/infra/prisma-tenant-extension";
import { sumFunnelMetrics, type FunnelMetrics } from "@/lib/analytics/funnel-metrics";
import { listNotFoundHits } from "@/lib/storefront/not-found-counter";
import { getCurrentTenantId } from "@/lib/tenant/context";
import { McpRequestError } from "../tool-errors";
import type { AnyMcpToolDefinition } from "../tool-definition";

const DAY_MS = 86_400_000;
const DEFAULT_LOOKBACK_DAYS = 30;
const MAX_RANGE_DAYS = 92;
const MAX_SITES = 50;
const MAX_FUNNELS_PER_SITE = 50;
const MAX_AD_ROWS = 100;
const MAX_FAILED_JOB_KINDS = 20;
const STUCK_PROCESSING_MS = 10 * 60_000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const POSTBACK_STATUSES = ["PENDING", "DISPATCHING", "ACKNOWLEDGED", "FAILED", "DEAD", "SUPPRESSED"] as const;
const POSTBACK_ERROR_SAMPLE = 500;
const POSTBACK_TOP_ERRORS = 5;
const MAX_ERROR_TEXT = 300;

const rangeShape = {
  startDate: z.string().regex(DATE_RE, "Use YYYY-MM-DD").optional(),
  endDate: z.string().regex(DATE_RE, "Use YYYY-MM-DD").optional(),
  timezone: z.string().optional(),
};

function dayInTimezone(date: Date, timezone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

function dayMs(value: string, field: string): number {
  const ts = Date.parse(`${value}T00:00:00Z`);
  if (Number.isNaN(ts)) throw new McpRequestError(`Invalid date for ${field}: "${value}"`);
  return ts;
}

async function resolveRange(input: { startDate?: string; endDate?: string; timezone?: string }) {
  const timezone = input.timezone ?? (await getSiteTimezone());
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
  } catch {
    throw new McpRequestError(`Invalid timezone: "${timezone}"`);
  }
  const now = new Date();
  const endDateStr = input.endDate ?? dayInTimezone(now, timezone);
  const startDateStr = input.startDate ?? dayInTimezone(new Date(now.getTime() - DEFAULT_LOOKBACK_DAYS * DAY_MS), timezone);
  const startTs = dayMs(startDateStr, "startDate");
  const endTs = dayMs(endDateStr, "endDate");
  if (startTs > endTs) {
    throw new McpRequestError(`Invalid date range: endDate "${endDateStr}" is before startDate "${startDateStr}".`);
  }
  if ((endTs - startTs) / DAY_MS + 1 > MAX_RANGE_DAYS) {
    throw new McpRequestError(`Date range is too long: at most ${MAX_RANGE_DAYS} days.`);
  }
  const { startDate, endDate } = convertDateRangeToUtc(startDateStr, endDateStr, timezone);
  return { start: startDate, end: endDate, startDateStr, endDateStr, timezone };
}

const ratio = (n: number, d: number) => (d > 0 ? n / d : null);

function withRates(m: FunnelMetrics) {
  return {
    ...m,
    rates: {
      lp2Ctr: ratio(m.lp2, m.lp2Base),
      checkoutCtr: ratio(m.checkout, m.pcBase),
      orderRate: ratio(m.orders, m.checkout),
      payRate: ratio(m.paid, m.orders),
      aov: ratio(m.revenue, m.paid),
    },
  };
}

function maskRecipient(recipient: string): string {
  if (/^https?:\/\//i.test(recipient)) {
    try {
      return new URL(recipient).origin;
    } catch {
      return "[url]";
    }
  }
  const at = recipient.indexOf("@");
  if (at > 0) return `${recipient[0]}***${recipient.slice(at)}`;
  return recipient.length > 4 ? `${recipient.slice(0, 2)}***` : "***";
}

function campaignRollup(rows: Array<{ creatives?: Array<{ platform: string; campaignName: string | null; spendMinor: number; linkClicks: number | null; clicks: number; conversions: number }> }>) {
  const byCampaign = new Map<string, { platform: string; campaignName: string; spendMinor: number; linkClicks: number; conversions: number }>();
  for (const row of rows) {
    for (const c of row.creatives ?? []) {
      const campaignName = c.campaignName ?? "(no campaign)";
      const key = `${c.platform}::${campaignName}`;
      const acc = byCampaign.get(key) ?? { platform: c.platform, campaignName, spendMinor: 0, linkClicks: 0, conversions: 0 };
      acc.spendMinor += c.spendMinor;
      acc.linkClicks += c.linkClicks ?? c.clicks;
      acc.conversions += c.conversions;
      byCampaign.set(key, acc);
    }
  }
  const all = [...byCampaign.values()].sort((a, b) => b.spendMinor - a.spendMinor);
  return { campaigns: all.slice(0, MAX_AD_ROWS), campaignsTruncated: all.length > MAX_AD_ROWS };
}

function maskErrorText(text: string | null): string | null {
  if (!text) return text;
  return text
    .replace(/https?:\/\/[^\s"'<>)]+/gi, (m) => maskRecipient(m))
    .replace(/[^\s"'<>@(),;:]+@[^\s"'<>@(),;]+/g, (m) => maskRecipient(m));
}

interface AttemptJson {
  at?: number;
  error?: string;
}

function lastAttemptError(attempts: unknown): { error: string; at: number | null } | null {
  if (!Array.isArray(attempts) || attempts.length === 0) return null;
  const last = attempts[attempts.length - 1] as AttemptJson | null;
  if (!last || typeof last.error !== "string" || !last.error) return null;
  return { error: last.error, at: typeof last.at === "number" ? last.at : null };
}

export function monitoringTools(): AnyMcpToolDefinition[] {
  return [
    {
      name: "query_metric",
      title: "Query funnel metrics",
      description:
        "Funnel stage counts (unique visitors) and revenue per site and funnel for a date range, with derived rates: lp2Ctr, checkoutCtr, orderRate, payRate (fractions, null when the denominator is 0) and aov. Revenue and aov are in minor units of the currency (cents for USD: 5000 is 50.00). Dates are YYYY-MM-DD in timezone (default site timezone), range at most 92 days, default last 30 days. clickIdOnly (default true) counts only visits that arrived with an ad click id from a non-datacenter network. Optional host, funnelId and tags narrow the result (tags: a value, key:value, or key: for funnels without that key; values of one key are alternatives, different keys must all match); at most 50 sites and 50 funnels per site are returned (truncated: true when cut).",
      requiredFeature: "ANALYTICS",
      writeAccess: false,
      respectsFunnelVisibility: true,
      inputSchema: z
        .object({
          ...rangeShape,
          clickIdOnly: z.boolean().optional(),
          host: z.string().optional(),
          funnelId: z.string().optional(),
          tags: z.array(z.string()).optional(),
        })
        .strict(),
      async handler(input) {
        const range = await resolveRange(input);
        const principal = getPrincipal();
        if (!principal) throw new McpRequestError("No authenticated caller.");
        const visible = await resolveVisibleFunnels({ id: principal.userId });
        // A silent zero would read as "no orders"; the same message for unknown ids keeps existence hidden.
        if (input.funnelId && !visible.all && !visible.funnelIds.includes(input.funnelId)) {
          throw new McpRequestError(`Funnel "${input.funnelId}" not found or not visible to you.`);
        }
        const result = await loadPageMetrics({
          start: range.start,
          end: range.end,
          clickIdOnly: input.clickIdOnly ?? true,
          visible,
          tags: input.tags,
        });
        const host = input.host?.toLowerCase();
        let truncated = false;
        let sites = result.sites.filter((s) => !host || s.host.toLowerCase() === host);
        if (input.funnelId) {
          const hasRows = sites.some((s) => s.funnels.some((f) => f.funnelId === input.funnelId));
          if (!hasRows && (await getTenantPrisma().funnel.count({ where: { id: input.funnelId } })) === 0) {
            throw new McpRequestError(`Funnel "${input.funnelId}" not found or not visible to you.`);
          }
          sites = sites
            .map((s) => {
              const funnels = s.funnels.filter((f) => f.funnelId === input.funnelId);
              return { ...s, funnels, metrics: sumFunnelMetrics(funnels.map((f) => f.metrics)) };
            })
            .filter((s) => s.funnels.length > 0);
        }
        const narrowed = !!host || !!input.funnelId;
        const total = narrowed ? sumFunnelMetrics(sites.map((s) => s.metrics)) : result.total;
        if (sites.length > MAX_SITES) {
          sites = sites.slice(0, MAX_SITES);
          truncated = true;
        }
        const out = sites.map((s) => {
          if (s.funnels.length > MAX_FUNNELS_PER_SITE) truncated = true;
          return {
            host: s.host,
            metrics: withRates(s.metrics),
            funnels: s.funnels.slice(0, MAX_FUNNELS_PER_SITE).map((f) => ({
              funnelId: f.funnelId,
              name: f.name,
              metrics: withRates(f.metrics),
            })),
          };
        });
        return {
          range: { startDate: range.startDateStr, endDate: range.endDateStr, timezone: range.timezone },
          currency: result.currency,
          currencyIssue: result.currencyIssue,
          total: withRates(narrowed ? total : result.total),
          sites: out,
          truncated,
        };
      },
    },
    {
      name: "diagnose_funnel",
      title: "Diagnose a funnel",
      description:
        "Explains why a funnel step has few or no visitors, clicks or conversions (for example an empty or low LP2). Start with findings, which name the likely causes: visits recorded under another funnel, a landing page shared by funnels, clicks that stopped at a certain time, nobody clicking, clicks that never reach the next step. steps lists each page in visiting order with, for this funnel: visitors, measured (visitors whose time, scroll and clicks are known), clickedButton (clicked any link or button), continuedToNext (later seen on the next step, whichever funnel recorded it), median active seconds and scroll depth, reachedBottom; recordedUnderOtherFunnels has the same numbers for landing page visits recorded elsewhere, and timeline splits all visits of a landing page into buckets (hours for one day, longer for longer ranges). Times are UTC. continuedToNext can be lower than clickedButton because some in-app browsers change the visitor id between pages. funnelId takes the id or the exact funnel name, so no lookup is needed first. Dates are YYYY-MM-DD in timezone (default site timezone), range at most 92 days, default last 30 days; pass the day in question for hourly detail. clickIdOnly (default true) counts only visitors with an ad click id from a non-datacenter network. Follow up with get_page_links for the page's links and list_audit_log for what changed around the time.",
      requiredFeature: "ANALYTICS",
      writeAccess: false,
      respectsFunnelVisibility: true,
      inputSchema: z.object({ ...rangeShape, funnelId: z.string().min(1), clickIdOnly: z.boolean().optional() }).strict(),
      async handler(input) {
        const range = await resolveRange(input);
        const principal = getPrincipal();
        if (!principal) throw new McpRequestError("No authenticated caller.");
        const clickIdOnly = input.clickIdOnly ?? true;
        const result = await loadFunnelDiagnosis({
          funnel: input.funnelId,
          start: range.start,
          end: range.end,
          clickIdOnly,
          visible: await resolveVisibleFunnels({ id: principal.userId }),
        });
        if (!result) throw new McpRequestError(`Funnel "${input.funnelId}" not found or not visible to you.`);
        if ("ambiguous" in result) {
          throw new McpRequestError(`Several funnels are named "${input.funnelId}". Pass one of these ids: ${result.ambiguous!.join(", ")}.`);
        }
        return { range: { startDate: range.startDateStr, endDate: range.endDateStr, timezone: range.timezone }, clickIdOnly, ...result };
      },
    },
    {
      name: "get_ad_spend",
      title: "Get ad spend",
      description:
        "Ad spend, impressions, link clicks, platform-reported conversions and revenue per funnel and ad account, grouped by currency (amounts in minor units), compared with onsite orders. Dates are YYYY-MM-DD in timezone (default site timezone), range at most 92 days, default last 30 days. At most 100 rows per currency.",
      requiredFeature: "MARKETING",
      writeAccess: false,
      inputSchema: z.object({ ...rangeShape, funnelId: z.string().optional() }).strict(),
      async handler(input) {
        const range = await resolveRange(input);
        const vm = await loadAdReconciliation({
          start: range.start,
          end: range.end,
          startDateStr: range.startDateStr,
          endDateStr: range.endDateStr,
          timezone: range.timezone,
          funnelId: input.funnelId,
        });
        return {
          range: { startDate: range.startDateStr, endDate: range.endDateStr, timezone: range.timezone },
          currencyGroups: vm.currencyGroups.map((g) => ({
            currency: g.currency,
            totals: {
              spendMinor: g.totals.spendMinor,
              impressions: g.totals.impressions,
              linkClicks: g.totals.linkClicks,
              platformConversions: g.totals.platformConversions,
              platformRevenueMinor: g.totals.platformRevenueMinor,
              onsiteOrders: g.totals.onsiteOrders,
            },
            ...campaignRollup(g.rows),
            truncated: g.rows.length > MAX_AD_ROWS,
            rows: g.rows.slice(0, MAX_AD_ROWS).map((r) => ({
              funnelId: r.funnelId,
              funnelName: r.funnelName,
              platform: r.platform,
              account: r.accountLabel,
              spendMinor: r.spendMinor,
              impressions: r.impressions,
              linkClicks: r.linkClicks,
              platformConversions: r.platformConversions,
              platformRevenueMinor: r.platformRevenueMinor,
              onsiteOrders: r.onsiteOrders,
            })),
          })),
          staleConnections: vm.staleConnections,
        };
      },
    },
    {
      name: "get_payment_health",
      title: "Get payment health",
      description:
        "Payment intents created in a date range, per provider: created, captured, failed, canceled, processing and successRate (captured / created, null when none), plus stuckProcessing: intents in PROCESSING for over 10 minutes (all time). Dates are YYYY-MM-DD in timezone (default site timezone), range at most 92 days, default last 30 days. Error messages are not stored for payment intents.",
      requiredFeature: "ORDERS",
      writeAccess: false,
      inputSchema: z.object(rangeShape).strict(),
      async handler(input) {
        const range = await resolveRange(input);
        const db = getTenantPrisma();
        const [groups, stuckProcessing] = await Promise.all([
          db.paymentIntent.groupBy({
            by: ["provider", "status"],
            where: { createdAt: { gte: range.start, lte: range.end } },
            _count: { _all: true },
          }),
          db.paymentIntent.count({
            where: { status: "PROCESSING", updatedAt: { lt: new Date(Date.now() - STUCK_PROCESSING_MS) } },
          }),
        ]);
        const byProvider = new Map<string, Record<string, number>>();
        for (const g of groups as Array<{ provider: string; status: string; _count: { _all: number } }>) {
          const row = byProvider.get(g.provider) ?? {};
          row[g.status] = (row[g.status] ?? 0) + g._count._all;
          byProvider.set(g.provider, row);
        }
        const providers = [...byProvider.entries()].map(([provider, c]) => {
          const created = Object.values(c).reduce((a, b) => a + b, 0);
          return {
            provider,
            created,
            captured: c.CAPTURED ?? 0,
            failed: c.FAILED ?? 0,
            canceled: c.CANCELED ?? 0,
            processing: c.PROCESSING ?? 0,
            successRate: ratio(c.CAPTURED ?? 0, created),
          };
        });
        return {
          range: { startDate: range.startDateStr, endDate: range.endDateStr, timezone: range.timezone },
          providers,
          stuckProcessing,
        };
      },
    },
    {
      name: "list_dispatches",
      title: "List message dispatches",
      description:
        "Outgoing messages (emails, webhooks), newest first, with status, template, masked recipient (email keeps first character and domain, URLs keep the host), last error and attempt count, plus counts by status for the same filter. Filters: status, channel, startDate/endDate (YYYY-MM-DD in timezone, default site timezone; range at most 92 days when either is given). limit defaults to 50, max 200.",
      requiredFeature: "SETTINGS_LOGS",
      writeAccess: false,
      inputSchema: z
        .object({
          ...rangeShape,
          status: z.string().optional(),
          channel: z.string().optional(),
          limit: z.number().int().min(1).optional(),
        })
        .strict(),
      async handler(input) {
        const where: Record<string, unknown> = {};
        if (input.status) where.status = input.status;
        if (input.channel) where.channel = input.channel;
        if (input.startDate || input.endDate) {
          const range = await resolveRange(input);
          where.createdAt = { gte: range.start, lte: range.end };
        }
        const db = getTenantPrisma();
        const countWhere = { ...where };
        delete countWhere.status;
        const [rows, counts] = await Promise.all([
          db.dispatch.findMany({
            where,
            orderBy: { createdAt: "desc" },
            take: Math.min(200, input.limit ?? 50),
            select: { channel: true, status: true, templateKey: true, recipient: true, lastError: true, attemptCount: true, createdAt: true },
          }),
          db.dispatch.groupBy({ by: ["status"], where: countWhere, _count: { _all: true } }),
        ]);
        return {
          dispatches: rows.map((r) => ({
            channel: r.channel,
            status: r.status,
            templateKey: r.templateKey,
            recipient: maskRecipient(r.recipient),
            lastError: maskErrorText(r.lastError),
            attemptCount: r.attemptCount,
            createdAt: r.createdAt,
          })),
          countsByStatus: Object.fromEntries(
            (counts as Array<{ status: string; _count: { _all: number } }>).map((c) => [c.status, c._count._all]),
          ),
        };
      },
    },
    {
      name: "get_system_health",
      title: "Get system health",
      description:
        "Overall health status, failed background jobs in the last 24 hours grouped by kind with their full count and the latest failure reason (the 20 kinds with the most failures; failedJobsTruncated: true when more kinds failed), failed ad syncs in the last 24 hours with their error, and every cron job's last run time with overdue: true when the last run is older than twice its interval.",
      requiredFeature: "SETTINGS_LOGS",
      writeAccess: false,
      inputSchema: z.object({}).strict(),
      async handler() {
        const db = getTenantPrisma();
        const since = new Date(Date.now() - DAY_MS);
        const cache = getCache();
        const failedWhere = { status: "FAILED" as const, updatedAt: { gte: since } };
        const [health, jobGroups, syncs, crons] = await Promise.all([
          loadSystemHealth(),
          db.job.groupBy({
            by: ["kind"],
            where: failedWhere,
            _count: { _all: true },
            orderBy: { _count: { kind: "desc" } },
            take: MAX_FAILED_JOB_KINDS + 1,
          }),
          db.adSyncRun.findMany({
            where: { status: "FAILED", startedAt: { gte: since } },
            orderBy: { startedAt: "desc" },
            take: 50,
            select: { connectionId: true, startedAt: true, error: true },
          }),
          Promise.all(
            CRON_JOBS.map(async (job) => {
              let last: number | null = null;
              try {
                const v = await cache.get<number>(`cron:last:${job.name}`);
                last = typeof v === "number" && Number.isFinite(v) ? v : null;
              } catch {
                last = null;
              }
              return {
                name: job.name,
                lastRun: last === null ? null : new Date(last).toISOString(),
                overdue: last !== null && Date.now() - last > 2 * job.intervalMs,
              };
            }),
          ),
        ]);
        const groups = jobGroups as Array<{ kind: string; _count: { _all: number } }>;
        const failedJobs = await Promise.all(
          groups.slice(0, MAX_FAILED_JOB_KINDS).map(async (g) => {
            const latest = await db.job.findFirst({
              where: { ...failedWhere, kind: g.kind },
              orderBy: { updatedAt: "desc" },
              select: { failureReason: true },
            });
            return { kind: g.kind, count: g._count._all, latestFailureReason: latest?.failureReason ?? null };
          }),
        );
        return {
          health,
          failedJobs,
          failedJobsTruncated: groups.length > MAX_FAILED_JOB_KINDS,
          failedAdSyncs: syncs.map((s) => ({
            connectionId: s.connectionId,
            startedAt: s.startedAt.toISOString(),
            error: s.error,
          })),
          crons,
        };
      },
    },
    {
      name: "list_not_found_hits",
      title: "List missing-page hits",
      description:
        "Storefront requests for pages that do not exist (the visitor saw the not-found page), per host and path over the last `minutes` (default 60, 5 to 10080): hits (all requests), adHits (requests carrying an ad click id such as fbclid/gclid/ttclid or utm_source/campaign_id/ad_id, from real networks) and crawlerAdHits (the same from ad-platform crawlers and datacenter networks, which still means a live ad points at a missing page), lastSeenAt and sampleQuery (the latest query string, click id values masked). Counts are kept per hour, so a window starting mid-hour includes that whole hour; a path is listed only when it was hit inside the window. adOnly lists only paths with ad hits of either kind. Scanner paths (wp-*, .env, .git, cgi-bin, .php) and file requests other than .html are never counted, nor are agent probes. Each row has key (host and path), its identity for a collection watch. Most ad hits first; limit defaults to 100, max 200.",
      requiredFeature: "ANALYTICS",
      writeAccess: false,
      inputSchema: z
        .object({
          minutes: z.number().int().min(5).max(10080).optional(),
          adOnly: z.boolean().optional(),
          host: z.string().optional(),
          limit: z.number().int().min(1).max(200).optional(),
        })
        .strict(),
      async handler(input) {
        const minutes = input.minutes ?? 60;
        const adOnly = input.adOnly ?? false;
        const rows = await listNotFoundHits(getCurrentTenantId(), {
          since: new Date(Date.now() - minutes * 60_000),
          adOnly,
          host: input.host || undefined,
          limit: input.limit ?? 100,
        });
        return { minutes, adOnly, rows: rows.map((r) => ({ key: `${r.host}${r.path}`, ...r })) };
      },
    },
    {
      name: "get_postback_health",
      title: "Get postback health",
      description:
        "Server-side conversion postbacks to ad platforms created in a date range, per platform: counts by status (PENDING waiting or retrying, DISPATCHING, ACKNOWLEDGED accepted by the platform, FAILED and DEAD given up, SUPPRESSED not sent by consent or rules), total, failed (FAILED + DEAD), failureRate (failed / total) and topErrors: the 5 most frequent last-attempt errors among failing and retrying postbacks (sampled from the latest 500), with count and lastAt. Platform is unknown when the destination was deleted. Dates are YYYY-MM-DD in timezone (default site timezone), range at most 92 days, default last 30 days. A caller limited to some funnels sees only postbacks of ad accounts bound to those funnels.",
      requiredFeature: "MARKETING",
      writeAccess: false,
      respectsFunnelVisibility: true,
      inputSchema: z.object(rangeShape).strict(),
      async handler(input) {
        const range = await resolveRange(input);
        const principal = getPrincipal();
        if (!principal) throw new McpRequestError("No authenticated caller.");
        const visible = await resolveVisibleFunnels({ id: principal.userId });
        const db = getTenantPrisma();
        const rangeOut = { startDate: range.startDateStr, endDate: range.endDateStr, timezone: range.timezone };
        const scope = visible.all ? "all" : "visible-funnels";
        const destinations = (await db.adConversionDestination.findMany({
          select: { id: true, connectionId: true, connection: { select: { platform: true } } },
        })) as Array<{ id: string; connectionId: string; connection: { platform: string } | null }>;
        const platformOf = new Map(destinations.map((d) => [d.id, d.connection?.platform ?? "unknown"]));

        let destinationFilter: { in: string[] } | undefined;
        if (!visible.all) {
          const funnelIds = visible.funnelIds ?? [];
          const bound = funnelIds.length
            ? ((await db.funnelAdConnection.findMany({ where: { funnelId: { in: funnelIds } }, select: { connectionId: true } })) as Array<{ connectionId: string }>)
            : [];
          const connections = new Set(bound.map((b) => b.connectionId));
          const ids = destinations.filter((d) => connections.has(d.connectionId)).map((d) => d.id);
          if (ids.length === 0) return { range: rangeOut, scope, platforms: [] };
          destinationFilter = { in: ids };
        }

        const createdAt = { gte: range.start, lte: range.end };
        const [groups, failing] = await Promise.all([
          db.postback.groupBy({
            by: ["destinationId", "status"],
            where: { createdAt, ...(destinationFilter ? { destinationId: destinationFilter } : {}) },
            _count: { _all: true },
          }),
          db.postback.findMany({
            where: {
              createdAt,
              ...(destinationFilter ? { destinationId: destinationFilter } : {}),
              OR: [{ status: { in: ["FAILED", "DEAD"] } }, { status: "PENDING", attemptCount: { gt: 0 } }],
            },
            orderBy: { updatedAt: "desc" },
            take: POSTBACK_ERROR_SAMPLE,
            select: { destinationId: true, attempts: true, updatedAt: true },
          }),
        ]);

        const byPlatform = new Map<string, { counts: Record<string, number>; errors: Map<string, { count: number; lastAt: number }> }>();
        const entry = (platform: string) => {
          let e = byPlatform.get(platform);
          if (!e) {
            e = { counts: Object.fromEntries(POSTBACK_STATUSES.map((s) => [s, 0])), errors: new Map() };
            byPlatform.set(platform, e);
          }
          return e;
        };
        for (const g of groups as Array<{ destinationId: string; status: string; _count: { _all: number } }>) {
          const counts = entry(platformOf.get(g.destinationId) ?? "unknown").counts;
          counts[g.status] = (counts[g.status] ?? 0) + g._count._all;
        }
        for (const row of failing as Array<{ destinationId: string; attempts: unknown; updatedAt: Date }>) {
          const last = lastAttemptError(row.attempts);
          if (!last) continue;
          const text = (maskErrorText(last.error) ?? "").slice(0, MAX_ERROR_TEXT);
          const errors = entry(platformOf.get(row.destinationId) ?? "unknown").errors;
          const at = last.at ?? row.updatedAt.getTime();
          const acc = errors.get(text) ?? { count: 0, lastAt: 0 };
          acc.count += 1;
          acc.lastAt = Math.max(acc.lastAt, at);
          errors.set(text, acc);
        }

        const platforms = [...byPlatform.entries()].map(([platform, e]) => {
          const total = Object.values(e.counts).reduce((a, b) => a + b, 0);
          const failed = (e.counts.FAILED ?? 0) + (e.counts.DEAD ?? 0);
          return {
            platform,
            total,
            counts: e.counts,
            failed,
            failureRate: ratio(failed, total),
            topErrors: [...e.errors.entries()]
              .sort((a, b) => b[1].count - a[1].count || b[1].lastAt - a[1].lastAt)
              .slice(0, POSTBACK_TOP_ERRORS)
              .map(([error, v]) => ({ error, count: v.count, lastAt: new Date(v.lastAt).toISOString() })),
          };
        });
        platforms.sort((a, b) => b.failed - a.failed || b.total - a.total);
        return { range: rangeOut, scope, platforms };
      },
    },
  ];
}
