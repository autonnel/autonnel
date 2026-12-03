import { describe, it, expect, vi } from "vitest";
import { ShopifyFulfillmentAdapter } from "./fulfillment-adapter";
import { ExternalRef } from "../../../domain/value-objects/external-ref";

function clientReturning(fulfillments: unknown) {
  return { query: vi.fn(async () => ({ order: { fulfillments } })) } as any;
}

describe("ShopifyFulfillmentAdapter", () => {
  it("maps an in-transit fulfillment with tracking", async () => {
    const adapter = new ShopifyFulfillmentAdapter(
      clientReturning([
        { displayStatus: "IN_TRANSIT", trackingInfo: [{ company: "USPS", number: "1Z", url: "https://t/1Z" }] },
      ]),
    );
    const result = await adapter.readFulfillment(ExternalRef.of("gid://shopify/Order/9"));
    expect(result.status).toBe("in_transit");
    expect(result.carrier).toBe("USPS");
    expect(result.trackingNumber).toBe("1Z");
  });

  it("maps a delivered fulfillment", async () => {
    const adapter = new ShopifyFulfillmentAdapter(
      clientReturning([{ displayStatus: "DELIVERED", trackingInfo: [{ number: "X" }] }]),
    );
    const result = await adapter.readFulfillment(ExternalRef.of("gid://o/1"));
    expect(result.status).toBe("delivered");
  });

  it("returns unfulfilled when there are no fulfillments", async () => {
    const adapter = new ShopifyFulfillmentAdapter(clientReturning([]));
    const result = await adapter.readFulfillment(ExternalRef.of("gid://o/1"));
    expect(result.status).toBe("unfulfilled");
  });

  it("returns unknown for an unrecognized display status (never a regression)", async () => {
    const adapter = new ShopifyFulfillmentAdapter(
      clientReturning([{ displayStatus: "WEIRD", trackingInfo: [] }]),
    );
    const result = await adapter.readFulfillment(ExternalRef.of("gid://o/1"));
    expect(result.status).toBe("unknown");
  });

  it("reads the backend order number from the order name through the Order operation", async () => {
    const client = { query: vi.fn(async () => ({ order: { name: "#1015" } })) } as any;
    const number = await new ShopifyFulfillmentAdapter(client).readOrderNumber(ExternalRef.of("gid://shopify/Order/ord1"));
    expect(number).toBe("1015");
    expect(client.query.mock.calls[0][0]).toMatch(/query Order\(\$id: ID!\)[\s\S]*\bname\b/);
    expect(client.query.mock.calls[0][1]).toEqual({ id: "gid://shopify/Order/ord1" });
  });

  it("returns null when the order or its name is missing", async () => {
    const missing = { query: vi.fn(async () => ({ order: null })) } as any;
    expect(await new ShopifyFulfillmentAdapter(missing).readOrderNumber(ExternalRef.of("gid://o/1"))).toBeNull();
    const blank = { query: vi.fn(async () => ({ order: { name: " " } })) } as any;
    expect(await new ShopifyFulfillmentAdapter(blank).readOrderNumber(ExternalRef.of("gid://o/1"))).toBeNull();
  });
});
