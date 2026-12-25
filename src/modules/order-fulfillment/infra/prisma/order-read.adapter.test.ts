import { describe, it, expect } from "vitest";
import { PrismaOrderReadAdapter, buildOrderListWhere } from "./order-read.adapter";
import { orderStorefrontHost } from "../../application/order-dashboard-read-model";
import type { OrderRow } from "./order-mapper";

function row(over: Partial<OrderRow & { createdAt: Date }> = {}): OrderRow & { createdAt: Date } {
  return {
    id: "ord_1",
    tenantId: "t1",
    orderNumber: "1001",
    saleRef: "sale_1",
    status: "PAID",
    capturedTotal: 10000,
    currencyCode: "USD",
    customerEmail: "a@b.co",
    customerName: "Ann",
    customerPhone: null,
    checkoutLanguage: null,
    lines: [
      { externalRef: "v1", title: "Item", quantity: 2, unitPriceMinor: 5000, lineTotalMinor: 10000 },
    ],
    trackingCarrier: "ups",
    trackingNumber: "1Z",
    trackingUrl: "u",
    refunds: [{ transactionId: "t1", amountMinor: 500 }],
    backendOrderRef: "gid://o/1",
    backendOrderNumber: null,
    attribution: { sessionId: "sess_1" },
    note: "vip",
    contactChannel: "email",
    contactNormalized: "a@b.co",
    hashedIdentity: "h_1",
    paymentProvider: null,
    address: { line1: "1 St", city: "X", countryCode: "US", postalCode: "00000" },
    createdAt: new Date("2026-01-02T00:00:00.000Z"),
    ...over,
  };
}

function fakeDb(rows: Array<OrderRow & { createdAt: Date }>) {
  return {
    captured: { whereList: null as unknown, whereCount: null as unknown },
    order: {
      findMany: async (args: { where: unknown }) => rows,
      findUnique: async (args: { where: { id: string } }) =>
        rows.find((r) => r.id === args.where.id) ?? null,
      count: async (args: { where: unknown }) => rows.length,
    },
  };
}

describe("PrismaOrderReadAdapter", () => {
  it("carries order lines on list items for product thumbnails", async () => {
    const adapter = new PrismaOrderReadAdapter(fakeDb([row(), row({ id: "ord_2", lines: null as never })]) as never);
    const page = await adapter.list({ filters: {}, page: 1, limit: 30 });
    expect(page.items[0].lines).toEqual([{ externalRef: "v1", title: "Item", quantity: 2 }]);
    expect(page.items[1].lines).toEqual([]);
  });

  it("maps a list page with pagination metadata", async () => {
    const db = fakeDb([row()]);
    const adapter = new PrismaOrderReadAdapter(db as never);
    const page = await adapter.list({ filters: {}, page: 1, limit: 30 });
    expect(page.total).toBe(1);
    expect(page.totalPages).toBe(1);
    expect(page.items[0]).toMatchObject({
      orderNumber: "1001",
      capturedTotalMinor: 10000,
      customerEmail: "a@b.co",
      trackingNumber: "1Z",
    });
    expect(page.items[0].createdAt).toBe("2026-01-02T00:00:00.000Z");
  });

  it("projects detail with lines, refunds, note and attribution", async () => {
    const adapter = new PrismaOrderReadAdapter(fakeDb([row()]) as never);
    const detail = await adapter.detail("ord_1");
    expect(detail).not.toBeNull();
    expect(detail!.lines).toHaveLength(1);
    expect(detail!.lines[0].lineTotalMinor).toBe(10000);
    expect(detail!.refunds[0].amountMinor).toBe(500);
    expect(detail!.refundedMinor).toBe(500);
    expect(detail!.note).toBe("vip");
    expect(detail!.attribution?.sessionId).toBe("sess_1");
  });

  it("returns null for an unknown order id", async () => {
    const adapter = new PrismaOrderReadAdapter(fakeDb([row()]) as never);
    expect(await adapter.detail("missing")).toBeNull();
  });

  it("builds a status + search filter where clause", async () => {
    let capturedWhere: Record<string, unknown> | null = null;
    const db = {
      order: {
        findMany: async (args: { where: Record<string, unknown> }) => {
          capturedWhere = args.where;
          return [] as never;
        },
        findUnique: async () => null,
        count: async () => 0,
      },
    };
    const adapter = new PrismaOrderReadAdapter(db as never);
    await adapter.list({ filters: { status: ["PAID", "SHIPPED"], search: "ann" }, page: 1, limit: 10 });
    expect(capturedWhere).toMatchObject({ status: { in: ["PAID", "SHIPPED"] } });
    expect((capturedWhere as unknown as { OR: unknown[] }).OR).toHaveLength(2);
  });

  it("returns attributes by key order and the default key as tags", async () => {
    const assignment = (key: object, value: string) => ({ key, value: { value } });
    const name = { name: "name", isDefault: true, position: 0 };
    const tagged = { ...row(), tagAssignments: [assignment({ name: "Reason", isDefault: false, position: 1 }, "late"), assignment(name, "VIP"), assignment(name, "b")] } as never;
    const adapter = new PrismaOrderReadAdapter(fakeDb([tagged]) as never);
    const [item] = (await adapter.list({ filters: {}, page: 1, limit: 10 })).items;
    expect(item.tags).toEqual(["VIP", "b"]);
    expect(Object.entries(item.attributes)).toEqual([["name", ["VIP", "b"]], ["Reason", ["late"]]]);
    expect((await adapter.detail("ord_1"))?.attributes).toEqual({ name: ["VIP", "b"], Reason: ["late"] });
    const bare = new PrismaOrderReadAdapter(fakeDb([row()]) as never);
    expect((await bare.list({ filters: {}, page: 1, limit: 10 })).items[0]).toMatchObject({ tags: [], attributes: {} });
  });

  it("exposes the recorded storefront host on list items and detail", async () => {
    const adapter = new PrismaOrderReadAdapter(
      fakeDb([row({ attribution: { sessionId: "s", storefrontHost: "brand-a.com", firstSeenUrl: "https://lp.brand-b.com/x" } })]) as never,
    );
    const page = await adapter.list({ filters: {}, page: 1, limit: 30 });
    expect(page.items[0].storefrontHost).toBe("brand-a.com");
    expect((await adapter.detail("ord_1"))!.storefrontHost).toBe("brand-a.com");
  });

  it("falls back to the first-seen URL host for older orders, else null", async () => {
    const legacy = new PrismaOrderReadAdapter(
      fakeDb([row({ attribution: { sessionId: "s", firstSeenUrl: "https://Shop.Brand-B.com/lp?utm_source=x" } })]) as never,
    );
    expect((await legacy.list({ filters: {}, page: 1, limit: 30 })).items[0].storefrontHost).toBe("shop.brand-b.com");

    const none = new PrismaOrderReadAdapter(fakeDb([row({ attribution: null })]) as never);
    expect((await none.list({ filters: {}, page: 1, limit: 30 })).items[0].storefrontHost).toBeNull();
    expect((await none.detail("ord_1"))!.storefrontHost).toBeNull();
  });

  it("filters by storefront host with a JSON path clause on both count and page queries", async () => {
    const seen: unknown[] = [];
    const db = {
      order: {
        findMany: async (args: { where: unknown }) => {
          seen.push(args.where);
          return [] as never;
        },
        findUnique: async () => null,
        count: async (args: { where: unknown }) => {
          seen.push(args.where);
          return 42;
        },
      },
    };
    const adapter = new PrismaOrderReadAdapter(db as never);
    const page = await adapter.list({ filters: { domain: "Brand-A.com", status: ["PAID"] }, page: 2, limit: 10 });
    expect(page.total).toBe(42);
    expect(page.totalPages).toBe(5);
    expect(seen).toHaveLength(2);
    for (const where of seen) {
      expect(where).toEqual({
        status: { in: ["PAID"] },
        attribution: { path: ["storefrontHost"], equals: "brand-a.com" },
      });
    }
    await adapter.forExport({ domain: "brand-a.com" });
    expect(seen[2]).toEqual({ attribution: { path: ["storefrontHost"], equals: "brand-a.com" } });
  });
});

describe("buildOrderListWhere", () => {
  it("omits the attribution clause for a missing or blank domain", () => {
    expect(buildOrderListWhere({})).toEqual({});
    expect(buildOrderListWhere({ domain: "   " })).toEqual({});
  });

  it("combines domain with search and date range", () => {
    const where = buildOrderListWhere({ domain: "a.com", search: "ann", dateFrom: "2026-01-01" });
    expect(where.attribution).toEqual({ path: ["storefrontHost"], equals: "a.com" });
    expect(where.OR).toHaveLength(2);
    expect(where.createdAt).toEqual({ gte: new Date("2026-01-01") });
  });
});

describe("payment provider", () => {
  it("filters by provider", () => {
    expect(buildOrderListWhere({ paymentProvider: "STRIPE" })).toMatchObject({ paymentProvider: { in: ["STRIPE", "stripe"] } });
    expect(buildOrderListWhere({})).not.toHaveProperty("paymentProvider");
  });

  it("projects the provider on list items", async () => {
    const adapter = new PrismaOrderReadAdapter(fakeDb([row({ paymentProvider: "COD" })]) as never);
    const page = await adapter.list({ filters: {}, page: 1, limit: 10 });
    expect(page.items[0].paymentProvider).toBe("COD");
  });
});

describe("orderStorefrontHost", () => {
  it("prefers storefrontHost, then the first-seen URL host, else null", () => {
    expect(orderStorefrontHost({ storefrontHost: "A.com", firstSeenUrl: "https://b.com" })).toBe("a.com");
    expect(orderStorefrontHost({ firstSeenUrl: "https://b.com/p" })).toBe("b.com");
    expect(orderStorefrontHost({ firstSeenUrl: "not a url" })).toBeNull();
    expect(orderStorefrontHost({ sessionId: "s" } as never)).toBeNull();
    expect(orderStorefrontHost(null)).toBeNull();
  });
});
