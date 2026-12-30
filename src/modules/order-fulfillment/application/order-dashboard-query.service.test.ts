import { describe, it, expect } from "vitest";
import { OrderDashboardQueryService } from "./order-dashboard-query.service";
import type {
  OrderReadPort,
  OrderVisitReadPort,
  OrderEmailReadPort,
  OrderDetailView,
  OrderListItem,
  OrderListPage,
  OrderListSource,
} from "./order-dashboard-read-model";

function detail(over: Partial<OrderDetailView> = {}): OrderDetailView {
  return {
    id: "ord_1",
    orderNumber: "1001",
    status: "PAID",
    saleRef: "sale_1",
    capturedTotalMinor: 10000,
    currencyCode: "USD",
    customerEmail: "a@b.co",
    customerName: "Ann",
    customerPhone: null,
    checkoutLanguage: null,
    lines: [],
    trackingCarrier: null,
    trackingNumber: null,
    trackingUrl: null,
    backendOrderRef: null,
    note: null,
    attribution: { sessionId: "sess_1" },
    storefrontHost: null,
    paymentProvider: null,
    contactChannel: null,
    contactNormalized: null,
    hashedIdentity: null,
    address: null,
    refunds: [],
    refundedMinor: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    tags: [],
    attributes: {},
    ...over,
  };
}

function fakeOrders(d: OrderDetailView | null): OrderReadPort {
  const item: OrderListItem = {
    id: "ord_1",
    orderNumber: "1001",
    status: "PAID",
    saleRef: "sale_1",
    capturedTotalMinor: 10000,
    currencyCode: "USD",
    customerEmail: "a@b.co",
    customerName: "Ann",
    trackingNumber: null,
    storefrontHost: null,
    paymentProvider: null,
    tags: [],
    attributes: {},
    lines: [],
    createdAt: "2026-01-01T00:00:00.000Z",
  };
  const page: OrderListPage = { items: [item], total: 1, page: 1, limit: 30, totalPages: 1 };
  return {
    list: async () => page,
    detail: async () => d,
    count: async () => 1,
    heads: async () => [{ id: item.id, createdAt: new Date(item.createdAt) }],
    byIds: async () => [item],
  };
}

const visitsPort: OrderVisitReadPort = {
  bySession: async (sessionId, limit) => ({
    visits: [{ url: `/p?s=${sessionId}`, kind: "PAGE_VIEW", occurredAt: "2026-01-01T00:00:00.000Z" }],
    total: limit,
  }),
};

const emailsPort: OrderEmailReadPort = {
  byOrder: async (orderId) => [
    {
      id: "d1",
      templateKey: "order.receipt",
      recipient: "a@b.co",
      subject: `Receipt ${orderId}`,
      status: "SENT",
      attemptCount: 1,
      lastError: null,
      senderHost: null,
      createdAt: "2026-01-01T00:00:00.000Z",
    },
  ],
};

describe("OrderDashboardQueryService", () => {
  it("clamps the list limit", async () => {
    const svc = new OrderDashboardQueryService(fakeOrders(detail()), visitsPort, emailsPort);
    const captured: number[] = [];
    const orders: OrderReadPort = {
      list: async (input) => {
        captured.push(input.limit);
        return { items: [], total: 0, page: input.page, limit: input.limit, totalPages: 0 };
      },
      detail: async () => null,
      count: async () => 0,
      heads: async () => [],
      byIds: async () => [],
    };
    await new OrderDashboardQueryService(orders, visitsPort, emailsPort).list({}, 1, 9999);
    await new OrderDashboardQueryService(orders, visitsPort, emailsPort).list({}, 1, 0);
    expect(captured).toEqual([500, 30]);
    void svc;
  });

  it("bundles detail with emails and session visits", async () => {
    const svc = new OrderDashboardQueryService(fakeOrders(detail()), visitsPort, emailsPort);
    const bundle = await svc.detail("ord_1");
    expect(bundle).not.toBeNull();
    expect(bundle!.order.orderNumber).toBe("1001");
    expect(bundle!.emails[0].subject).toBe("Receipt ord_1");
    expect(bundle!.visits).toHaveLength(1);
    expect(bundle!.visitsTotal).toBe(50);
  });

  it("returns empty visits when the order has no session attribution", async () => {
    const svc = new OrderDashboardQueryService(
      fakeOrders(detail({ attribution: null })),
      visitsPort,
      emailsPort,
    );
    const bundle = await svc.detail("ord_1");
    expect(bundle!.visits).toEqual([]);
    expect(bundle!.visitsTotal).toBe(0);
  });

  it("returns null detail for a missing order", async () => {
    const svc = new OrderDashboardQueryService(fakeOrders(null), visitsPort, emailsPort);
    expect(await svc.detail("missing")).toBeNull();
  });
});

describe("OrderDashboardQueryService tag filter", () => {
  function capturing() {
    const calls: unknown[] = [];
    const port = {
      list: async (input: { filters: unknown }) => {
        calls.push(input.filters);
        return { items: [], total: 0, page: 1, limit: 30, totalPages: 1 };
      },
      heads: async (filters: unknown) => {
        calls.push(filters);
        return [];
      },
      detail: async () => null,
    } as unknown as OrderReadPort;
    return { port, calls };
  }
  const tags = { terms: async (t: readonly string[]) => t.map((value) => ({ key: "name", value })) };

  it("resolves filter tags into terms for list and export", async () => {
    const { port, calls } = capturing();
    const svc = new OrderDashboardQueryService(port, {} as never, {} as never, tags);
    await svc.list({ tags: ["vip"], status: ["PAID"] }, 1, 30);
    for await (const _ of svc.forExport({ tags: ["vip"] }));
    expect(calls).toEqual([
      { tags: ["vip"], status: ["PAID"], tagTerms: [{ key: "name", value: "vip" }] },
      { tags: ["vip"], tagTerms: [{ key: "name", value: "vip" }] },
    ]);
  });
});

describe("OrderDashboardQueryService export", () => {
  // Hydrates in reverse, as the database gives no order for an id list.
  function source(prefix: string, minutes: number[]) {
    const rows = minutes.map((m, i) => ({ id: `${prefix}${i}`, createdAt: new Date(Date.UTC(2026, 0, 1) + m * 60_000) })).reverse();
    const batches: number[] = [];
    const port: OrderListSource = {
      count: async () => rows.length,
      heads: async (_filters, take) => rows.slice(0, take),
      byIds: async (ids) => {
        batches.push(ids.length);
        return rows.filter((r) => ids.includes(r.id)).reverse().map((r) => ({ id: r.id, createdAt: r.createdAt.toISOString() }) as OrderListItem);
      },
    };
    return { port, batches };
  }
  const evens = (n: number) => Array.from({ length: n }, (_, i) => i * 2);
  const odds = (n: number) => evens(n).map((m) => m + 1);
  async function run(orders: OrderListSource, unpaid: OrderListSource, filters = { unpaid: true }) {
    const svc = new OrderDashboardQueryService(orders as OrderReadPort, visitsPort, emailsPort, undefined, unpaid);
    const batches: string[][] = [];
    for await (const items of svc.forExport(filters)) batches.push(items.map((o) => o.id));
    return batches;
  }

  it("merges orders and unpaid checkouts newest first across batches", async () => {
    const orders = source("o", evens(600));
    const unpaid = source("u", odds(600));
    const batches = await run(orders.port, unpaid.port);
    expect(batches.map((b) => b.length)).toEqual([500, 500, 200]);
    expect(batches.flat()).toEqual(Array.from({ length: 600 }, (_, i) => [`u${599 - i}`, `o${599 - i}`]).flat());
    expect(Math.max(...orders.batches, ...unpaid.batches)).toBeLessThanOrEqual(500);
  });

  it("puts the order first when both have the same time", async () => {
    expect(await run(source("o", [5]).port, source("u", [5, 6]).port)).toEqual([["u1", "o0", "u0"]]);
  });

  it("leaves unpaid checkouts out unless asked", async () => {
    expect(await run(source("o", [1, 2]).port, source("u", [3]).port, { unpaid: false })).toEqual([["o1", "o0"]]);
  });

  it("stops at 10,000 rows over both sources", async () => {
    const batches = await run(source("o", evens(6000)).port, source("u", odds(6000)).port);
    expect(batches.flat()).toHaveLength(10_000);
    expect(batches.flat().at(-1)).toBe("o1000");
  });

  it("yields nothing when nothing matches", async () => {
    expect(await run(source("o", []).port, source("u", []).port)).toEqual([]);
  });
});
