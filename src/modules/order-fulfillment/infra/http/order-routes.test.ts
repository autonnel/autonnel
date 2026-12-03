import { describe, it, expect } from "vitest";
import { handleResync } from "./order-routes";

const ctx = {
  syncFulfillmentStatus: { sweep: async () => ({ scanned: 0, advanced: 0 }) },
  markOrderDelivered: {
    execute: async (id: string) =>
      id === "missing" ? { changed: false, state: "NOT_FOUND" } : { changed: true, state: "DELIVERED" },
  },
} as never;

describe("order-routes", () => {
  it("handleResync runs the sweep and returns 200 JSON", async () => {
    const res = await handleResync(ctx);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ scanned: 0, advanced: 0 });
  });

});
