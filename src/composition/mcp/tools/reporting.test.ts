import { describe, it, expect, vi, beforeEach } from "vitest";

const state = vi.hoisted(() => ({
  list: vi.fn(),
  markDelivered: vi.fn(),
  setTags: vi.fn(),
  previewTags: vi.fn(),
  setAttributes: vi.fn(),
  previewAttributes: vi.fn(),
  loadStatsData: vi.fn(),
}));

vi.mock("@/composition/order-fulfillment-deps", () => ({
  makeOrderDashboardQuery: () => ({ list: state.list }),
  buildOrderFulfillmentDeps: () => ({}),
}));
vi.mock("@/composition/make-order-fulfillment", () => ({
  makeOrderFulfillment: () => ({ markOrderDelivered: { execute: state.markDelivered }, orderTags: { set: state.setTags, preview: state.previewTags, setAttributes: state.setAttributes, previewAttributes: state.previewAttributes } }),
}));
vi.mock("@/composition/analytics/make-stats", () => ({ loadStatsData: state.loadStatsData }));

import { reportingTools } from "./reporting";

const ctx = { locals: {} };
const byName = (name: string) => {
  const tool = reportingTools().find((t) => t.name === name);
  if (!tool) throw new Error(`no tool ${name}`);
  return tool;
};

const emptyPage = { items: [], total: 0, page: 1, limit: 20, totalPages: 1 };

beforeEach(() => vi.clearAllMocks());

describe("reportingTools descriptors", () => {
  it("guards orders with ORDERS and stats with ANALYTICS", () => {
    const byToolName = Object.fromEntries(reportingTools().map((t) => [t.name, t]));
    expect(Object.keys(byToolName).sort()).toEqual(["deliver_order", "get_stats", "list_orders", "set_order_tags"]);
    expect(byToolName.set_order_tags.requiredFeature).toBe("ORDERS");
    expect(byToolName.list_orders.requiredFeature).toBe("ORDERS");
    expect(byToolName.deliver_order.requiredFeature).toBe("ORDERS");
    expect(byToolName.get_stats.requiredFeature).toBe("ANALYTICS");
    expect(reportingTools().filter((t) => t.writeAccess).map((t) => t.name)).toEqual([
      "deliver_order",
      "set_order_tags",
    ]);
  });
});

describe("list_orders", () => {
  it("maps minor units to a decimal amount and passes filters through", async () => {
    state.list.mockResolvedValue({
      ...emptyPage,
      items: [
        {
          id: "o1",
          orderNumber: "20260227001",
          status: "PAID",
          saleRef: "sale_1",
          capturedTotalMinor: 3808,
          currencyCode: "USD",
          customerEmail: "j@example.com",
          customerName: "John Doe",
          trackingNumber: null,
          storefrontHost: "shop.example.com",
          createdAt: "2026-02-27T12:00:00.000Z",
        },
      ],
      total: 1,
    });
    const out: any = await byName("list_orders").handler(
      { status: ["PAID"], search: "20260227001", page: 1, limit: 20 },
      ctx,
    );
    expect(state.list).toHaveBeenCalledWith(
      { status: ["PAID"], search: "20260227001" },
      1,
      20,
    );
    expect(out.orders[0]).toMatchObject({
      id: "o1",
      orderNumber: "20260227001",
      status: "PAID",
      total: 38.08,
      currency: "USD",
      storefrontHost: "shop.example.com",
    });
    expect(out.pagination).toEqual({ page: 1, limit: 20, total: 1, totalPages: 1 });
  });

  it("forwards the date range under the read model's own field names", async () => {
    state.list.mockResolvedValue(emptyPage);
    await byName("list_orders").handler({ startDate: "2026-01-01", endDate: "2026-01-31" }, ctx);
    expect(state.list).toHaveBeenCalledWith(
      { dateFrom: "2026-01-01", dateTo: "2026-01-31" },
      1,
      20,
    );
  });

  it("passes a normalized domain filter and drops a blank one", async () => {
    state.list.mockResolvedValue(emptyPage);
    await byName("list_orders").handler({ domain: "  Shop.Example.com " }, ctx);
    expect(state.list).toHaveBeenLastCalledWith({ domain: "shop.example.com" }, 1, 20);
    await byName("list_orders").handler({ domain: "" }, ctx);
    expect(state.list).toHaveBeenLastCalledWith({}, 1, 20);
  });

  it("documents the domain filter and storefrontHost field in its description", () => {
    const tool = byName("list_orders");
    expect(tool.description).toMatch(/domain/);
    expect(tool.description).toMatch(/storefrontHost/);
    expect(tool.inputSchema.safeParse({ domain: "shop.example.com" }).success).toBe(true);
  });

  it("clamps limit to 100", async () => {
    state.list.mockResolvedValue(emptyPage);
    await byName("list_orders").handler({ limit: 5000 }, ctx);
    expect(state.list).toHaveBeenCalledWith({}, 1, 100);
  });

  it("rejects an unknown status value", () => {
    const parsed = byName("list_orders").inputSchema.safeParse({ status: ["SHIPPING"] });
    expect(parsed.success).toBe(false);
  });

  it("rejects a funnelId argument, which the read model cannot filter on", () => {
    const parsed = byName("list_orders").inputSchema.safeParse({ funnelId: "f1" });
    expect(parsed.success).toBe(false);
  });

  it("does not turn an empty status array into a { status: [] } filter", async () => {
    state.list.mockResolvedValue(emptyPage);
    await byName("list_orders").handler({ status: [] }, ctx);
    expect(state.list).toHaveBeenCalledWith({}, 1, 20);
  });
});

describe("deliver_order", () => {
  it("returns the use-case result when the order exists", async () => {
    state.markDelivered.mockResolvedValue({ changed: true, state: "DELIVERED", orderId: "o1" });
    const out: any = await byName("deliver_order").handler({ orderId: "o1" }, ctx);
    expect(state.markDelivered).toHaveBeenCalledWith("o1");
    expect(out).toEqual({ changed: true, state: "DELIVERED", orderId: "o1" });
  });

  it("raises a not-found error instead of returning NOT_FOUND as success", async () => {
    state.markDelivered.mockResolvedValue({ changed: false, state: "NOT_FOUND" });
    await expect(byName("deliver_order").handler({ orderId: "nope" }, ctx)).rejects.toThrow(/nope/);
  });

  // MarkOrderDeliveredService.execute can return changed:false without throwing whenever the
  // order was not deliverable, already delivered, or in a terminal refund state - none of those
  // are a success and none may come back as an ordinary tool result.
  it.each(["PENDING", "DELIVERED", "PARTIALLY_REFUNDED", "REFUNDED"])(
    "raises an error naming the state when changed is false and state is %s",
    async (orderState) => {
      state.markDelivered.mockResolvedValue({ changed: false, state: orderState });
      await expect(
        byName("deliver_order").handler({ orderId: "o1" }, ctx),
      ).rejects.toThrow(new RegExp(`o1.*${orderState}`, "s"));
    },
  );
});

describe("get_stats", () => {
  it("converts the date range to UTC and returns per-step rows", async () => {
    state.loadStatsData.mockResolvedValue([{ funnelId: "f1", checkoutViews: 10 }]);
    const out: any = await byName("get_stats").handler(
      { funnelId: "f1", startDate: "2026-02-01", endDate: "2026-02-28", timezone: "UTC" },
      ctx,
    );
    expect(state.loadStatsData).toHaveBeenCalledWith(
      expect.objectContaining({ funnelId: "f1" }),
    );
    const call = state.loadStatsData.mock.calls[0][0];
    expect(call.fromBucketKey).toMatch(/^2026-02-01T/);
    expect(out.stats).toEqual([{ funnelId: "f1", checkoutViews: 10 }]);
    expect(out.query.funnelId).toBe("f1");
  });

  it("defaults to the last 30 days when no range is given", async () => {
    state.loadStatsData.mockResolvedValue([]);
    const out: any = await byName("get_stats").handler({}, ctx);
    expect(state.loadStatsData).toHaveBeenCalledOnce();
    expect(out.query.funnelId).toBeNull();
    const call = state.loadStatsData.mock.calls[0][0];
    const spanDays =
      (Date.parse(call.toBucketKey) - Date.parse(call.fromBucketKey)) / 86_400_000;
    expect(spanDays).toBeGreaterThan(29);
    expect(spanDays).toBeLessThan(32);
  });

  it("rejects a malformed startDate instead of letting it surface as a server fault", async () => {
    await expect(
      byName("get_stats").handler({ startDate: "not-a-date", endDate: "2026-01-31" }, ctx),
    ).rejects.toThrow(/startDate/);
    expect(state.loadStatsData).not.toHaveBeenCalled();
  });

  it("rejects a malformed endDate instead of letting it surface as a server fault", async () => {
    await expect(
      byName("get_stats").handler({ startDate: "2026-01-01", endDate: "not-a-date" }, ctx),
    ).rejects.toThrow(/endDate/);
    expect(state.loadStatsData).not.toHaveBeenCalled();
  });

  it("rejects an invalid timezone instead of letting it surface as a server fault", async () => {
    await expect(
      byName("get_stats").handler(
        { startDate: "2026-01-01", endDate: "2026-01-31", timezone: "Not/AZone" },
        ctx,
      ),
    ).rejects.toThrow(/Not\/AZone/);
    expect(state.loadStatsData).not.toHaveBeenCalled();
  });

  it("takes exact timestamps as given, whatever the timezone", async () => {
    state.loadStatsData.mockResolvedValue([]);
    const out: any = await byName("get_stats").handler(
      { startDate: "2026-12-31T03:00:00Z", endDate: "2026-12-31T07:00:00+00:00", timezone: "Asia/Shanghai" },
      ctx,
    );
    const call = state.loadStatsData.mock.calls[0][0];
    expect(call.fromBucketKey).toBe("2026-12-31T03:00:00.000Z");
    expect(call.toBucketKey).toBe("2026-12-31T07:00:00.000Z");
    expect(out.query.timezone).toBe("Asia/Shanghai");
  });

  it("reads plain days as whole days in the timezone", async () => {
    state.loadStatsData.mockResolvedValue([]);
    await byName("get_stats").handler({ startDate: "2026-12-31", endDate: "2026-12-31", timezone: "Asia/Shanghai" }, ctx);
    const call = state.loadStatsData.mock.calls[0][0];
    expect(call.fromBucketKey).toBe("2026-12-30T16:00:00.000Z");
    expect(call.toBucketKey).toMatch(/^2026-12-31T15:59:59/);
  });

  it.each(["2026-12-31T03:00:00", "Dec 31 2026", "2026-02-30", "2026-13-45", "2026-12-31T25:00:00Z"])(
    "rejects %s with a 400-style error instead of a server fault",
    async (value) => {
      await expect(byName("get_stats").handler({ startDate: value, endDate: "2027-01-01" }, ctx)).rejects.toThrow(/YYYY-MM-DD/);
      expect(state.loadStatsData).not.toHaveBeenCalled();
    },
  );

  it("rejects an inverted range instead of silently returning no data", async () => {
    await expect(
      byName("get_stats").handler({ startDate: "2026-02-10", endDate: "2026-02-01" }, ctx),
    ).rejects.toThrow(/2026-02-10|2026-02-01/);
    expect(state.loadStatsData).not.toHaveBeenCalled();
  });
});

describe("order tags over MCP", () => {
  it("list_orders passes the tags filter and returns tags per order", async () => {
    state.list.mockResolvedValue({
      ...emptyPage,
      items: [{ id: "o1", orderNumber: "1", status: "PAID", saleRef: "s", capturedTotalMinor: 100, currencyCode: "USD", customerEmail: "a@b.co", customerName: null, trackingNumber: null, storefrontHost: null, paymentProvider: null, tags: ["VIP"], createdAt: "2026-01-01T00:00:00.000Z" }],
    });
    const out = (await byName("list_orders").handler({ tags: ["vip"] }, ctx as never)) as { orders: Array<{ tags: string[] }> };
    expect(state.list.mock.calls[0][0]).toMatchObject({ tags: ["vip"] });
    expect(out.orders[0].tags).toEqual(["VIP"]);
  });

  it("set_order_tags returns the stored tags", async () => {
    state.setTags.mockResolvedValue({ state: "OK", tags: ["VIP"], attributes: { name: ["VIP"] } });
    expect(await byName("set_order_tags").handler({ orderId: "o1", tags: ["vip"] }, ctx as never)).toEqual({ orderId: "o1", tags: ["VIP"], attributes: { name: ["VIP"] } });
    expect(state.setTags).toHaveBeenCalledWith("o1", ["vip"]);
  });

  it("set_order_tags sets other keys through attributes, but not together with tags", async () => {
    state.setAttributes.mockResolvedValue({ state: "OK", tags: [], attributes: { Reason: ["late"] } });
    const tool = byName("set_order_tags");
    expect(await tool.handler({ orderId: "o1", attributes: { Reason: ["late"] } }, ctx as never)).toEqual({ orderId: "o1", tags: [], attributes: { Reason: ["late"] } });
    expect(state.setAttributes).toHaveBeenCalledWith("o1", { Reason: ["late"] });
    await expect(tool.handler({ orderId: "o1" }, ctx as never)).rejects.toThrow("either tags or attributes");
    await expect(tool.handler({ orderId: "o1", tags: [], attributes: {} }, ctx as never)).rejects.toThrow("either tags or attributes");
  });

  it("set_order_tags reports an unknown order as not found", async () => {
    state.setTags.mockResolvedValue({ state: "NOT_FOUND" });
    await expect(byName("set_order_tags").handler({ orderId: "x", tags: [] }, ctx as never)).rejects.toThrow("Order not found: x");
  });
});

describe("list_orders tags parameter", () => {
  it("splits comma-joined values so ?tags=a,b works like repeated tags", async () => {
    state.list.mockResolvedValue(emptyPage);
    await byName("list_orders").handler({ tags: ["vip,refused", " late "] }, ctx as never);
    expect(state.list.mock.calls[0][0]).toMatchObject({ tags: ["vip", "refused", "late"] });
  });
});

describe("set_order_tags preview", () => {
  it("shows current and normalized tags", async () => {
    state.previewTags.mockResolvedValue({ state: "OK", before: ["a"], after: ["VIP", "late"] });
    expect(await byName("set_order_tags").preview!({ orderId: "o1", tags: ["vip", "late"] }, ctx as never)).toEqual({
      changes: [{ field: "tags", before: "a", after: "VIP, late" }],
    });
    expect(state.setTags).not.toHaveBeenCalled();
  });

  it("previews each key sent as attributes", async () => {
    state.previewAttributes.mockResolvedValue({ state: "OK", before: { name: ["a"] }, after: { name: ["a"], Reason: ["late"] } });
    expect(await byName("set_order_tags").preview!({ orderId: "o1", attributes: { Reason: ["late"] } }, ctx as never)).toEqual({
      changes: [{ field: "Reason", before: "", after: "late" }],
    });
  });

  it("throws when the order does not exist", async () => {
    state.previewTags.mockResolvedValue({ state: "NOT_FOUND" });
    await expect(byName("set_order_tags").preview!({ orderId: "x", tags: [] }, ctx as never)).rejects.toThrow("Order not found: x");
  });
});
