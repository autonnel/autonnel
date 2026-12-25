import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { emptyFunnelMetrics } from "@/lib/analytics/funnel-metrics";
import { McpRequestError } from "../tool-errors";

const loadPageMetrics = vi.fn();
const loadAdReconciliation = vi.fn();
const resolveVisibleFunnels = vi.fn();
const loadSystemHealth = vi.fn();
const cacheStore = new Map<string, unknown>();
const db = {
  funnel: { count: vi.fn() },
  paymentIntent: { groupBy: vi.fn(), count: vi.fn() },
  dispatch: { findMany: vi.fn(), groupBy: vi.fn() },
  job: { groupBy: vi.fn(), findFirst: vi.fn() },
  adSyncRun: { findMany: vi.fn() },
  adConversionDestination: { findMany: vi.fn() },
  funnelAdConnection: { findMany: vi.fn() },
  postback: { groupBy: vi.fn(), findMany: vi.fn() },
};
const listNotFoundHits = vi.fn();

vi.mock("@/composition/analytics/page-metrics", () => ({ loadPageMetrics: (q: unknown) => loadPageMetrics(q) }));
vi.mock("@/lib/dashboard/ads-reconciliation-data", () => ({ loadAdReconciliation: (q: unknown) => loadAdReconciliation(q) }));
vi.mock("@/lib/policy/visible-funnels", () => ({ resolveVisibleFunnels: (u: unknown) => resolveVisibleFunnels(u) }));
vi.mock("@/lib/dashboard/system-health", () => ({ loadSystemHealth: () => loadSystemHealth() }));
vi.mock("@/modules/identity/published/principal", () => ({ getPrincipal: () => ({ userId: "u1" }) }));
vi.mock("@/lib/config/keys", () => ({ getSiteTimezone: async () => "UTC" }));
vi.mock("@/modules/platform/infra/prisma-tenant-extension", () => ({ getTenantPrisma: () => db }));
vi.mock("@/lib/storefront/not-found-counter", () => ({ listNotFoundHits: (t: unknown, q: unknown) => listNotFoundHits(t, q) }));
vi.mock("@/lib/tenant/context", () => ({ getCurrentTenantId: () => "t1" }));
vi.mock("@/lib/adapters/cache", () => ({ getCache: () => ({ get: async (k: string) => cacheStore.get(k) ?? null }) }));

import { monitoringTools } from "./monitoring";

const tool = (name: string) => monitoringTools().find((t) => t.name === name)!;
const call = (name: string, input: unknown) => tool(name).handler(tool(name).inputSchema.parse(input), { locals: {} });

describe("monitoring tool definitions", () => {
  it("declares features, read-only and funnel visibility", () => {
    const rows = monitoringTools().map((t) => [t.name, t.requiredFeature, t.writeAccess, !!t.respectsFunnelVisibility]);
    expect(rows).toEqual([
      ["query_metric", "ANALYTICS", false, true],
      ["diagnose_funnel", "ANALYTICS", false, true],
      ["get_ad_spend", "MARKETING", false, false],
      ["get_payment_health", "ORDERS", false, false],
      ["list_dispatches", "SETTINGS_LOGS", false, false],
      ["get_system_health", "SETTINGS_LOGS", false, false],
      ["list_not_found_hits", "ANALYTICS", false, false],
      ["get_postback_health", "MARKETING", false, true],
    ]);
  });
});

describe("query_metric description", () => {
  it("states that revenue is in minor units", () => {
    expect(tool("query_metric").description).toMatch(/revenue and aov are in minor units of the currency/i);
  });
});

describe("query_metric", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resolveVisibleFunnels.mockResolvedValue({ all: false, funnelIds: ["f1"] });
  });

  function result() {
    const m = { ...emptyFunnelMetrics(), lp2: 5, lp2Base: 10, pcBase: 4, checkout: 2, orders: 2, paid: 1, revenue: 5000 };
    const zero = emptyFunnelMetrics();
    return {
      sites: [
        {
          host: "a.com",
          metrics: m,
          funnels: [
            { funnelId: "f1", name: "One", metrics: m },
            { funnelId: "f2", name: "Two", metrics: zero },
          ],
        },
      ],
      total: m,
      currency: "USD",
      currencyIssue: false,
    };
  }

  it("passes the user's visible funnels and clickIdOnly true by default", async () => {
    loadPageMetrics.mockResolvedValue(result());
    await call("query_metric", { startDate: "2026-01-01", endDate: "2026-01-10" });
    const q = loadPageMetrics.mock.calls[0][0];
    expect(resolveVisibleFunnels).toHaveBeenCalledWith({ id: "u1" });
    expect(q.visible).toEqual({ all: false, funnelIds: ["f1"] });
    expect(q.clickIdOnly).toBe(true);
    expect(q.start.toISOString()).toBe("2026-01-01T00:00:00.000Z");
  });

  it("adds derived rates, null when the denominator is 0", async () => {
    loadPageMetrics.mockResolvedValue(result());
    const out: any = await call("query_metric", { startDate: "2026-01-01", endDate: "2026-01-10" });
    expect(out.sites[0].metrics.rates).toEqual({ lp2Ctr: 0.5, checkoutCtr: 0.5, orderRate: 1, payRate: 0.5, aov: 5000 });
    expect(out.sites[0].funnels[1].metrics.rates).toEqual({ lp2Ctr: null, checkoutCtr: null, orderRate: null, payRate: null, aov: null });
    expect(out.currency).toBe("USD");
    expect(out.range.startDate).toBe("2026-01-01");
  });

  it("rejects a funnelId outside the caller's visibility instead of reporting zero", async () => {
    loadPageMetrics.mockResolvedValue(result());
    await expect(call("query_metric", { funnelId: "f2" })).rejects.toThrow(McpRequestError);
    await expect(call("query_metric", { funnelId: "f2" })).rejects.toThrow(/not found or not visible/);
    expect(loadPageMetrics).not.toHaveBeenCalled();
  });

  it("rejects an unknown funnelId (stale page context) instead of reporting zero", async () => {
    resolveVisibleFunnels.mockResolvedValue({ all: true });
    db.funnel.count.mockResolvedValue(0);
    loadPageMetrics.mockResolvedValue(result());
    await expect(call("query_metric", { funnelId: "gone" })).rejects.toThrow(/not found or not visible/);
    expect(db.funnel.count).toHaveBeenCalledWith({ where: { id: "gone" } });
  });

  it("with a funnelId without rows in range returns no rows and a zero total", async () => {
    resolveVisibleFunnels.mockResolvedValue({ all: true });
    db.funnel.count.mockResolvedValue(1);
    loadPageMetrics.mockResolvedValue(result());
    const out: any = await call("query_metric", { startDate: "2026-01-01", endDate: "2026-01-10", funnelId: "f9" });
    expect(out.sites).toEqual([]);
    expect(out.total.paid).toBe(0);
    expect(out.total.revenue).toBe(0);
    expect(out.total.rates.aov).toBeNull();
  });

  it("rebuilds site and total metrics from the kept funnels", async () => {
    const base = result();
    base.sites[0].metrics = { ...base.sites[0].metrics, paid: 99, revenue: 99999 };
    loadPageMetrics.mockResolvedValue(base);
    const out: any = await call("query_metric", { startDate: "2026-01-01", endDate: "2026-01-10", funnelId: "f1" });
    expect(out.total.paid).toBe(1);
    expect(out.total.revenue).toBe(5000);
    expect(out.total.rates.aov).toBe(5000);
    expect(out.sites[0].metrics.paid).toBe(1);
  });

  it("host narrowing totals only the kept sites", async () => {
    const r = result();
    r.sites.push({ ...r.sites[0], host: "b.com" });
    loadPageMetrics.mockResolvedValue(r);
    const out: any = await call("query_metric", { startDate: "2026-01-01", endDate: "2026-01-10", host: "b.com" });
    expect(out.sites.map((s: any) => s.host)).toEqual(["b.com"]);
    expect(out.total.revenue).toBe(5000);
    expect(out.total.paid).toBe(1);
  });

  it("narrows to a funnelId and host", async () => {
    loadPageMetrics.mockResolvedValue(result());
    const out: any = await call("query_metric", { startDate: "2026-01-01", endDate: "2026-01-10", funnelId: "f1", host: "a.com" });
    expect(out.sites[0].funnels.map((f: any) => f.funnelId)).toEqual(["f1"]);
    const none: any = await call("query_metric", { startDate: "2026-01-01", endDate: "2026-01-10", host: "b.com" });
    expect(none.sites).toEqual([]);
  });

  it("caps sites at 50 and flags truncated", async () => {
    const r = result();
    r.sites = Array.from({ length: 60 }, (_, i) => ({ ...r.sites[0], host: `h${i}` }));
    loadPageMetrics.mockResolvedValue(r);
    const out: any = await call("query_metric", { startDate: "2026-01-01", endDate: "2026-01-10" });
    expect(out.sites).toHaveLength(50);
    expect(out.truncated).toBe(true);
  });

  it("rejects a range over 92 days", async () => {
    await expect(call("query_metric", { startDate: "2026-01-01", endDate: "2026-06-01" })).rejects.toBeInstanceOf(McpRequestError);
  });

  it("rejects an invalid timezone", async () => {
    await expect(call("query_metric", { startDate: "2026-01-01", endDate: "2026-01-02", timezone: "Nope/Zone" })).rejects.toBeInstanceOf(McpRequestError);
  });
});

describe("get_ad_spend", () => {
  it("projects per-account and per-campaign figures", async () => {
    loadAdReconciliation.mockResolvedValue({
      currencyGroups: [
        {
          currency: "USD",
          totals: { spendMinor: 1000, linkClicks: 50, platformConversions: 3 },
          rows: [
            { funnelId: "f1", funnelName: "One", platform: "META", accountLabel: "Acct", spendMinor: 1000, impressions: 900, linkClicks: 50, platformConversions: 3, platformRevenueMinor: 9000, onsiteOrders: 2, creatives: [
              { platform: "META", campaignName: "Camp A", spendMinor: 600, linkClicks: 30, clicks: 40, conversions: 2 },
              { platform: "META", campaignName: "Camp A", spendMinor: 100, linkClicks: null, clicks: 5, conversions: 0 },
              { platform: "META", campaignName: "Camp B", spendMinor: 300, linkClicks: 15, clicks: 20, conversions: 1 },
            ] },
          ],
        },
      ],
      unassigned: [],
      staleConnections: [],
    });
    const out: any = await call("get_ad_spend", { startDate: "2026-01-01", endDate: "2026-01-10", funnelId: "f1" });
    const arg = loadAdReconciliation.mock.calls[0][0];
    expect(arg.startDateStr).toBe("2026-01-01");
    expect(arg.funnelId).toBe("f1");
    expect(arg.timezone).toBe("UTC");
    expect(out.currencyGroups[0].currency).toBe("USD");
    expect(out.currencyGroups[0].campaigns).toEqual([
      { platform: "META", campaignName: "Camp A", spendMinor: 700, linkClicks: 35, conversions: 2 },
      { platform: "META", campaignName: "Camp B", spendMinor: 300, linkClicks: 15, conversions: 1 },
    ]);
    expect(out.currencyGroups[0].campaignsTruncated).toBe(false);
    expect(out.currencyGroups[0].rows[0]).toEqual({
      funnelId: "f1", funnelName: "One", platform: "META", account: "Acct",
      spendMinor: 1000, impressions: 900, linkClicks: 50, platformConversions: 3, platformRevenueMinor: 9000, onsiteOrders: 2,
    });
  });
});

describe("get_payment_health", () => {
  beforeEach(() => vi.clearAllMocks());

  it("summarizes per provider and counts PROCESSING older than 10 minutes as stuck", async () => {
    db.paymentIntent.groupBy.mockResolvedValue([
      { provider: "stripe", status: "CAPTURED", _count: { _all: 8 } },
      { provider: "stripe", status: "FAILED", _count: { _all: 1 } },
      { provider: "stripe", status: "PROCESSING", _count: { _all: 1 } },
      { provider: "paypal", status: "CANCELED", _count: { _all: 2 } },
    ]);
    db.paymentIntent.count.mockResolvedValue(1);
    const now = Date.now();
    const out: any = await call("get_payment_health", { startDate: "2026-01-01", endDate: "2026-01-10" });
    expect(out.providers).toEqual([
      { provider: "stripe", created: 10, captured: 8, failed: 1, canceled: 0, processing: 1, successRate: 0.8 },
      { provider: "paypal", created: 2, captured: 0, failed: 0, canceled: 2, processing: 0, successRate: 0 },
    ]);
    expect(out.stuckProcessing).toBe(1);
    const where = db.paymentIntent.count.mock.calls[0][0].where;
    expect(where.status).toBe("PROCESSING");
    expect(now - where.updatedAt.lt.getTime()).toBeGreaterThanOrEqual(10 * 60_000 - 1000);
    expect(now - where.updatedAt.lt.getTime()).toBeLessThan(10 * 60_000 + 5000);
  });
});

describe("list_dispatches", () => {
  beforeEach(() => vi.clearAllMocks());

  it("masks recipients and returns counts by status", async () => {
    const createdAt = new Date("2026-01-02T00:00:00Z");
    db.dispatch.findMany.mockResolvedValue([
      { channel: "email", status: "FAILED", templateKey: "receipt", recipient: "alice@example.com", lastError: "boom", attemptCount: 3, createdAt },
      { channel: "webhook", status: "SENT", templateKey: "x", recipient: "https://hooks.example.com/secret/path?t=1", lastError: null, attemptCount: 1, createdAt },
    ]);
    db.dispatch.groupBy.mockResolvedValue([
      { status: "FAILED", _count: { _all: 1 } },
      { status: "SENT", _count: { _all: 1 } },
    ]);
    const out: any = await call("list_dispatches", { status: "FAILED", limit: 500 });
    expect(out.dispatches[0].recipient).toBe("a***@example.com");
    expect(out.dispatches[1].recipient).toBe("https://hooks.example.com");
    expect(out.countsByStatus).toEqual({ FAILED: 1, SENT: 1 });
    const args = db.dispatch.findMany.mock.calls[0][0];
    expect(args.take).toBe(200);
    expect(args.where.status).toBe("FAILED");
    expect(args.orderBy).toEqual({ createdAt: "desc" });
  });

  it("masks emails and URLs inside lastError", async () => {
    db.dispatch.findMany.mockResolvedValue([
      { channel: "webhook", status: "FAILED", templateKey: "x", recipient: "https://hooks.slack.com/services/T0/B0/SECRET", lastError: "POST https://hooks.slack.com/services/T0/B0/SECRET failed 404 for bob@example.com", attemptCount: 1, createdAt: new Date() },
    ]);
    db.dispatch.groupBy.mockResolvedValue([]);
    const out: any = await call("list_dispatches", {});
    expect(out.dispatches[0].lastError).toBe("POST https://hooks.slack.com failed 404 for b***@example.com");
  });

  it("defaults to a limit of 50", async () => {
    db.dispatch.findMany.mockResolvedValue([]);
    db.dispatch.groupBy.mockResolvedValue([]);
    await call("list_dispatches", {});
    expect(db.dispatch.findMany.mock.calls[0][0].take).toBe(50);
  });
});

describe("get_system_health", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cacheStore.clear();
    loadSystemHealth.mockResolvedValue({ status: "healthy", reason: null });
  });

  it("marks a cron overdue after twice its interval", async () => {
    const now = Date.now();
    cacheStore.set("cron:last:email.dispatch", now - 11 * 60_000);
    cacheStore.set("cron:last:ads.postback", now - 9 * 60_000);
    db.job.groupBy.mockResolvedValue([{ kind: "send", _count: { _all: 2 } }]);
    db.job.findFirst.mockResolvedValue({ failureReason: "newest" });
    db.adSyncRun.findMany.mockResolvedValue([{ connectionId: "c1", startedAt: new Date(now), status: "FAILED", error: "token" }]);
    const out: any = await call("get_system_health", {});
    const byName = Object.fromEntries(out.crons.map((c: any) => [c.name, c]));
    expect(byName["email.dispatch"].overdue).toBe(true);
    expect(byName["ads.postback"].overdue).toBe(false);
    expect(byName["fulfillment.sync"].lastRun).toBeNull();
    expect(out.health).toEqual({ status: "healthy", reason: null });
    expect(out.failedJobs).toEqual([{ kind: "send", count: 2, latestFailureReason: "newest" }]);
    expect(out.failedJobsTruncated).toBe(false);
    expect(out.failedAdSyncs).toEqual([{ connectionId: "c1", startedAt: expect.any(String), error: "token" }]);
  });

  it("counts every failed job per kind and caps the kinds at 20", async () => {
    db.adSyncRun.findMany.mockResolvedValue([]);
    const groups = Array.from({ length: 21 }, (_, i) => ({ kind: `k${i}`, _count: { _all: i === 0 ? 900 : 21 - i } }));
    db.job.groupBy.mockImplementation(async (args: { take?: number }) => groups.slice(0, args.take ?? groups.length));
    db.job.findFirst.mockImplementation(async (args: { where: { kind: string } }) => ({ failureReason: `reason ${args.where.kind}` }));
    const out: any = await call("get_system_health", {});
    expect(out.failedJobs).toHaveLength(20);
    expect(out.failedJobs[0]).toEqual({ kind: "k0", count: 900, latestFailureReason: "reason k0" });
    expect(out.failedJobsTruncated).toBe(true);
    const lookup = db.job.findFirst.mock.calls[0][0];
    expect(lookup).toMatchObject({ where: { kind: "k0", status: "FAILED" }, orderBy: { updatedAt: "desc" } });
  });
});

describe("list_not_found_hits", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listNotFoundHits.mockResolvedValue([]);
  });

  it("reads the last 60 minutes, all hits, 100 rows by default", async () => {
    const before = Date.now();
    const out: any = await call("list_not_found_hits", {});
    const [tenantId, q] = listNotFoundHits.mock.calls[0];
    expect(tenantId).toBe("t1");
    expect(q).toMatchObject({ adOnly: false, limit: 100 });
    expect(q.host).toBeUndefined();
    expect(before - q.since.getTime()).toBeGreaterThanOrEqual(60 * 60_000 - 5);
    expect(before - q.since.getTime()).toBeLessThan(60 * 60_000 + 1000);
    expect(out).toEqual({ minutes: 60, adOnly: false, rows: [] });
  });

  it("passes adOnly, host and limit and returns the rows (deleted page with Facebook clicks)", async () => {
    const row = { host: "shop.test", path: "/old-lp", hits: 4, adHits: 3, crawlerAdHits: 1, lastSeenAt: "2026-12-03T10:05:00.000Z", sampleQuery: "fbclid=***" };
    listNotFoundHits.mockResolvedValue([row]);
    const out: any = await call("list_not_found_hits", { minutes: 5, adOnly: true, host: "shop.test", limit: 200 });
    expect(listNotFoundHits.mock.calls[0][1]).toMatchObject({ adOnly: true, host: "shop.test", limit: 200 });
    expect(out.rows).toEqual([{ key: "shop.test/old-lp", ...row }]);
  });

  it("bounds minutes and limit", () => {
    const schema = tool("list_not_found_hits").inputSchema;
    expect(() => schema.parse({ minutes: 4 })).toThrow();
    expect(() => schema.parse({ minutes: 10081 })).toThrow();
    expect(() => schema.parse({ limit: 201 })).toThrow();
    expect(schema.parse({ minutes: 10080, limit: 200 })).toEqual({ minutes: 10080, limit: 200 });
  });
});

describe("get_postback_health", () => {
  it("reads postbacks by (tenantId, createdAt) through an index", () => {
    const model = /model Postback \{[\s\S]*?\n\}/.exec(readFileSync("prisma/schema.prisma", "utf8"))![0];
    expect(model).toMatch(/@@index\(\[tenantId, createdAt\]\)/);
  });

  const destinations = [
    { id: "d-meta", connectionId: "c-meta", connection: { platform: "META" } },
    { id: "d-tt", connectionId: "c-tt", connection: { platform: "TIKTOK" } },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    resolveVisibleFunnels.mockResolvedValue({ all: true });
    db.adConversionDestination.findMany.mockResolvedValue(destinations);
    db.funnelAdConnection.findMany.mockResolvedValue([]);
    db.postback.groupBy.mockResolvedValue([
      { destinationId: "d-meta", status: "ACKNOWLEDGED", _count: { _all: 90 } },
      { destinationId: "d-meta", status: "DEAD", _count: { _all: 6 } },
      { destinationId: "d-meta", status: "PENDING", _count: { _all: 4 } },
      { destinationId: "d-tt", status: "ACKNOWLEDGED", _count: { _all: 10 } },
      { destinationId: "d-gone", status: "FAILED", _count: { _all: 1 } },
    ]);
    const at = (iso: string) => new Date(iso).getTime();
    db.postback.findMany.mockResolvedValue([
      { destinationId: "d-meta", updatedAt: new Date("2026-12-03T10:00:00Z"), attempts: [{ attempt: 1, at: at("2026-12-03T10:00:00Z"), error: "Invalid OAuth access token for https://graph.facebook.com/v19.0/123?access_token=secret" }] },
      { destinationId: "d-meta", updatedAt: new Date("2026-12-03T09:00:00Z"), attempts: [{ attempt: 1, at: at("2026-12-03T09:00:00Z"), error: "Invalid OAuth access token for https://graph.facebook.com/v19.0/456?access_token=x" }] },
      { destinationId: "d-meta", updatedAt: new Date("2026-12-03T08:00:00Z"), attempts: [{ attempt: 1, at: 1, error: "timeout" }, { attempt: 2, at: at("2026-12-03T08:00:00Z") }] },
      ...Array.from({ length: 6 }, (_, i) => ({ destinationId: "d-meta", updatedAt: new Date(`2026-12-02T0${i}:00:00Z`), attempts: [{ attempt: 1, at: at(`2026-12-02T0${i}:00:00Z`), error: `err ${i}` }] })),
    ]);
  });

  it("counts every status per platform with totals and failure rate", async () => {
    const out: any = await call("get_postback_health", { startDate: "2026-12-01", endDate: "2026-12-03" });
    const meta = out.platforms.find((p: any) => p.platform === "META");
    expect(meta.total).toBe(100);
    expect(meta.counts).toEqual({ PENDING: 4, DISPATCHING: 0, ACKNOWLEDGED: 90, FAILED: 0, DEAD: 6, SUPPRESSED: 0 });
    expect(meta.failed).toBe(6);
    expect(meta.failureRate).toBeCloseTo(0.06);
    const tiktok = out.platforms.find((p: any) => p.platform === "TIKTOK");
    expect(tiktok).toMatchObject({ total: 10, failed: 0, failureRate: 0, topErrors: [] });
    expect(out.platforms.find((p: any) => p.platform === "unknown")).toMatchObject({ total: 1, failed: 1 });
    expect(out.range).toEqual({ startDate: "2026-12-01", endDate: "2026-12-03", timezone: "UTC" });
    const where = db.postback.groupBy.mock.calls[0][0].where;
    expect(where.createdAt.gte).toEqual(new Date("2026-12-01T00:00:00.000Z"));
    expect(where.destinationId).toBeUndefined();
  });

  it("groups the last error of failing postbacks, top 5 by count, masking URLs", async () => {
    const out: any = await call("get_postback_health", {});
    const meta = out.platforms.find((p: any) => p.platform === "META");
    expect(meta.topErrors).toHaveLength(5);
    expect(meta.topErrors[0]).toEqual({ error: "Invalid OAuth access token for https://graph.facebook.com", count: 2, lastAt: "2026-12-03T10:00:00.000Z" });
    expect(JSON.stringify(meta.topErrors)).not.toContain("secret");
    expect(meta.topErrors.map((e: any) => e.error)).not.toContain("timeout");
    const findArgs = db.postback.findMany.mock.calls[0][0];
    expect(findArgs.where.OR).toEqual([{ status: { in: ["FAILED", "DEAD"] } }, { status: "PENDING", attemptCount: { gt: 0 } }]);
  });

  it("scopes a funnel-restricted caller to connections bound to visible funnels", async () => {
    resolveVisibleFunnels.mockResolvedValue({ all: false, funnelIds: ["f1"] });
    db.funnelAdConnection.findMany.mockResolvedValue([{ connectionId: "c-tt" }]);
    db.postback.groupBy.mockResolvedValue([{ destinationId: "d-tt", status: "ACKNOWLEDGED", _count: { _all: 10 } }]);
    db.postback.findMany.mockResolvedValue([]);
    const out: any = await call("get_postback_health", {});
    expect(db.funnelAdConnection.findMany.mock.calls[0][0].where).toEqual({ funnelId: { in: ["f1"] } });
    expect(db.postback.groupBy.mock.calls[0][0].where.destinationId).toEqual({ in: ["d-tt"] });
    expect(db.postback.findMany.mock.calls[0][0].where.destinationId).toEqual({ in: ["d-tt"] });
    expect(out.platforms.map((p: any) => p.platform)).toEqual(["TIKTOK"]);
    expect(out.scope).toBe("visible-funnels");
  });

  it("returns nothing for a restricted caller without bound connections", async () => {
    resolveVisibleFunnels.mockResolvedValue({ all: false, funnelIds: [] });
    const out: any = await call("get_postback_health", {});
    expect(db.postback.groupBy).not.toHaveBeenCalled();
    expect(out.platforms).toEqual([]);
  });
});
