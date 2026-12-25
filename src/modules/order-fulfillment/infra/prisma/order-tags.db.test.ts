// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getBasePrisma } from "@/lib/db";
import { runWithContext } from "@/lib/tenant/context";
import { makeTags } from "@/composition/make-tags";
import { makeOrderDashboardQuery } from "@/composition/order-fulfillment-deps";
import type { Attributes } from "@/lib/tags/filter";

// LOCAL_DB=<connection string> npx vitest run <this file>.
const LOCAL_DB = process.env.LOCAL_DB;
const TENANT = "order-tags-db-test";
const base = () => getBasePrisma() as any;
const inTenant = <T>(run: () => Promise<T>) => runWithContext({ tenantId: TENANT, principal: null }, run) as Promise<T>;
const clear = async () => {
  await base().tagKey.deleteMany({ where: { tenantId: TENANT } });
  await base().order.deleteMany({ where: { tenantId: TENANT } });
};
const ORDERS: Record<string, Attributes> = {
  a: { name: ["VIP"], Reason: ["late"] },
  b: { name: ["refused"] },
  c: { Reason: ["lost"] },
  d: {},
};
const found = async (...tags: string[]) =>
  (await inTenant(() => makeOrderDashboardQuery().list({ tags }, 1, 30))).items.map((o) => o.orderNumber).sort().join("");

describe.skipIf(!LOCAL_DB)("order tag filter on a real database", () => {
  beforeAll(async () => {
    process.env.DATABASE_URL = LOCAL_DB;
    await clear();
    await inTenant(async () => {
      await makeTags().createKey({ name: "Reason", multi: false, requiredOn: [], appliesTo: ["order"] });
      for (const [id, attributes] of Object.entries(ORDERS)) {
        await base().order.create({ data: { id: `otd-${id}`, tenantId: TENANT, orderNumber: id, saleRef: id, capturedTotal: 1, currencyCode: "USD", customerEmail: "a@b.c", lines: [] } });
        await makeTags().set("order", `otd-${id}`, attributes);
      }
    });
  });
  afterAll(clear);

  it("matches any bare value, ignoring case, under any key", async () => {
    expect(await found("vip", "refused")).toBe("ab");
    expect(await found("LATE")).toBe("a");
  });
  it("combines keys with and, values of a key with or", async () => {
    expect(await found("Reason:late", "Reason:lost")).toBe("ac");
    expect(await found("Reason:late", "name:refused")).toBe("");
  });
  it("finds orders without a key", async () => {
    expect(await found("Reason:")).toBe("bd");
    expect(await found("Reason:", "Reason:lost")).toBe("bcd");
  });
  it("returns nothing for an unknown value and everything without a filter", async () => {
    expect(await found("nope")).toBe("");
    expect(await found()).toBe("abcd");
  });
});
