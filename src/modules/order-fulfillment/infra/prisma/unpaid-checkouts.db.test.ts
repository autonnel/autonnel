// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getBasePrisma } from "@/lib/db";
import { runWithContext } from "@/lib/tenant/context";
import { makeOrderDashboardQuery } from "@/composition/order-fulfillment-deps";
import type { OrderListFilters } from "@/modules/order-fulfillment/application/order-dashboard-read-model";

// LOCAL_DB=<connection string> npx vitest run <this file>.
const LOCAL_DB = process.env.LOCAL_DB;
const TENANT = "unpaid-db-test";
const base = () => getBasePrisma() as any;
const inTenant = <T>(run: () => Promise<T>) => runWithContext({ tenantId: TENANT, principal: null }, run) as Promise<T>;
const clear = async () => {
  for (const tenantId of [TENANT, `${TENANT}-other`]) {
    await base().order.deleteMany({ where: { tenantId } });
    await base().paymentIntent.deleteMany({ where: { tenantId } });
  }
};
const at = (day: number) => new Date(Date.UTC(2026, 0, day, 12));
const order = (saleRef: string, day: number) =>
  base().order.create({ data: { id: `updb-${saleRef}`, tenantId: TENANT, orderNumber: saleRef, saleRef, capturedTotal: 1, currencyCode: "USD", customerEmail: "paid@b.c", lines: [], createdAt: at(day) } });
const intent = (saleRef: string, day: number, status: string, email: string, over: object = {}) =>
  base().paymentIntent.create({
    data: {
      id: `updb-pi-${saleRef}`, tenantId: TENANT, saleRef, provider: "PAYPAL", amountMinor: 8999, currencyCode: "USD", captureMethod: "automatic", status, createdAt: at(day),
      checkoutSnapshot: { visitorId: `vis-${saleRef}`, host: "Shop.test", buyer: { channel: "email", normalized: email, fullName: "" }, lines: [{ variantExternalId: "v1", title: "Item", quantity: 2 }] },
      ...over,
    },
  });
const list = (filters: OrderListFilters, page = 1, limit = 30) => inTenant(() => makeOrderDashboardQuery().list(filters, page, limit));
const refs = async (filters: OrderListFilters, page = 1, limit = 30) => (await list(filters, page, limit)).items.map((o) => o.saleRef).join(" ");

describe.skipIf(!LOCAL_DB)("unpaid checkouts in the order list", () => {
  beforeAll(async () => {
    process.env.DATABASE_URL = LOCAL_DB;
    await clear();
    await order("o1", 1);
    await intent("o1", 1, "CAPTURED", "paid@b.c");
    await intent("u2", 2, "REQUIRES_PAYMENT", "deferred@express.invalid");
    await order("o3", 3);
    await intent("u4", 4, "CANCELED", "ann_x@b.c", { provider: "stripe" });
    await intent("late", 5, "CAPTURED", "paid@b.c");
    await intent("foreign", 5, "REQUIRES_PAYMENT", "x@b.c", { tenantId: `${TENANT}-other` });
  });
  afterAll(clear);

  it("lists only orders unless asked", async () => {
    expect(await refs({})).toBe("o3 o1");
  });
  it("merges by date and pages without gaps or repeats", async () => {
    expect(await refs({ unpaid: true })).toBe("u4 o3 u2 o1");
    expect(await refs({ unpaid: true }, 1, 3)).toBe("u4 o3 u2");
    expect(await refs({ unpaid: true }, 2, 3)).toBe("o1");
    expect(await list({ unpaid: true }, 2, 3)).toMatchObject({ total: 4, totalPages: 2 });
  });
  it("maps an unpaid row and hides the placeholder contact", async () => {
    const row = (await list({ unpaid: true })).items[2];
    expect(row).toMatchObject({ status: "UNPAID", unpaid: true, orderNumber: "", customerEmail: "", capturedTotalMinor: 8999, storefrontHost: "shop.test", createdAt: at(2).toISOString() });
    expect(row.lines).toEqual([{ externalRef: "v1", title: "Item", quantity: 2 }]);
  });
  it("applies search literally and never matches the placeholder", async () => {
    expect(await refs({ unpaid: true, search: "ANN_X" })).toBe("u4");
    expect(await refs({ unpaid: true, search: "ann%c" })).toBe("");
    expect(await refs({ unpaid: true, search: "express" })).toBe("");
  });
  it("finds a checkout by its exact user id", async () => {
    expect((await list({ unpaid: true })).items[2].visitorId).toBe("vis-u2");
    expect(await refs({ unpaid: true, search: "vis-u2" })).toBe("u2");
    expect(await refs({ unpaid: true, search: "vis-u" })).toBe("");
  });
  it("applies domain, payment and date filters", async () => {
    expect(await refs({ unpaid: true, domain: "shop.test" })).toBe("u4 u2");
    expect(await refs({ unpaid: true, paymentProvider: "STRIPE" })).toBe("u4");
    expect(await refs({ unpaid: true, dateFrom: "2026-01-02", dateTo: "2026-01-03" })).toBe("o3 u2");
  });
  it("leaves only orders when a status or tag filter is set", async () => {
    expect(await refs({ unpaid: true, status: ["PAID"] })).toBe("o3 o1");
    expect(await refs({ unpaid: true, tags: ["none"] })).toBe("");
  });
  it("exports the same rows", async () => {
    const rows = await inTenant(async () => {
      const all = [];
      for await (const items of makeOrderDashboardQuery().forExport({ unpaid: true })) all.push(...items);
      return all;
    });
    expect(rows.map((r) => r.saleRef)).toEqual(["u4", "o3", "u2", "o1"]);
  });
});
