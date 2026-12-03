import { describe, expect, it } from "vitest";
import { TagValidationError } from "@/lib/funnels/tags";
import { OrderTagsService, type OrderTagStorePort } from "./order-tags.service";

function store(orders: Record<string, string[]>, known: string[] = []) {
  const registered: string[] = [...known];
  const port: OrderTagStorePort = {
    async knownTags() {
      return [...registered];
    },
    async register(tags) {
      for (const t of tags) if (!registered.some((k) => k.toLowerCase() === t.toLowerCase())) registered.push(t);
    },
    async tagsOf(ids) {
      return ids.filter((id) => id in orders).map((id) => ({ id, tags: [...orders[id]] }));
    },
    async setTags(id, tags) {
      orders[id] = [...tags];
    },
  };
  return { port, orders, registered };
}

describe("OrderTagsService.set", () => {
  it("normalizes, uses the known spelling and registers the tags", async () => {
    const s = store({ o1: [] }, ["VIP"]);
    const out = await new OrderTagsService(s.port).set("o1", ["vip", " late  ship "]);
    expect(out).toEqual({ state: "OK", tags: ["VIP", "late ship"] });
    expect(s.orders.o1).toEqual(["VIP", "late ship"]);
    expect(s.registered).toEqual(["VIP", "late ship"]);
  });

  it("returns NOT_FOUND for an unknown order", async () => {
    expect(await new OrderTagsService(store({}).port).set("missing", ["a"])).toEqual({ state: "NOT_FOUND" });
  });

  it("rejects a tag with a comma", async () => {
    await expect(new OrderTagsService(store({ o1: [] }).port).set("o1", ["a,b"])).rejects.toThrow(TagValidationError);
  });

  it("rejects more than 20 tags naming the order", async () => {
    const tags = Array.from({ length: 21 }, (_, i) => `t${i}`);
    await expect(new OrderTagsService(store({ o1: [] }).port).set("o1", tags)).rejects.toThrow(
      "An order can have at most 20 tags",
    );
  });
});

describe("OrderTagsService.bulk", () => {
  it("adds to each order and skips an order already at 20 tags without changing it", async () => {
    const full = Array.from({ length: 20 }, (_, i) => `t${i}`);
    const s = store({ o1: ["a"], o2: [...full] });
    const out = await new OrderTagsService(s.port).bulk({ orderIds: ["o1", "o2", "nope"], add: ["x"] });
    expect(out.updated).toEqual(["o1"]);
    expect(out.skipped).toEqual([
      { id: "o2", reason: "TOO_MANY_TAGS" },
      { id: "nope", reason: "NOT_FOUND" },
    ]);
    expect(s.orders.o1).toEqual(["a", "x"]);
    expect(s.orders.o2).toEqual(full);
  });

  it("does not count an order that already has the tag as skipped", async () => {
    const s = store({ o1: ["X"] });
    const out = await new OrderTagsService(s.port).bulk({ orderIds: ["o1"], add: ["x"] });
    expect(out).toEqual({ updated: ["o1"], skipped: [] });
    expect(s.orders.o1).toEqual(["X"]);
  });

  it("removes case-insensitively", async () => {
    const s = store({ o1: ["VIP", "b"] }, ["VIP"]);
    await new OrderTagsService(s.port).bulk({ orderIds: ["o1"], remove: ["vip"] });
    expect(s.orders.o1).toEqual(["b"]);
  });

  it("uses the known spelling when adding", async () => {
    const s = store({ o1: [] }, ["VIP"]);
    await new OrderTagsService(s.port).bulk({ orderIds: ["o1"], add: ["vip"] });
    expect(s.orders.o1).toEqual(["VIP"]);
  });

  it("rejects more than 100 ids", async () => {
    const ids = Array.from({ length: 101 }, (_, i) => `o${i}`);
    await expect(new OrderTagsService(store({}).port).bulk({ orderIds: ids, add: ["x"] })).rejects.toThrow(
      TagValidationError,
    );
  });

  it("rejects a call with nothing to add or remove", async () => {
    await expect(new OrderTagsService(store({ o1: [] }).port).bulk({ orderIds: ["o1"] })).rejects.toThrow(
      TagValidationError,
    );
  });
});

describe("OrderTagsService.canonicalize", () => {
  it("maps filter tags to the known spelling without registering", async () => {
    const s = store({}, ["VIP"]);
    expect(await new OrderTagsService(s.port).canonicalize(["vip", "other"])).toEqual(["VIP", "other"]);
    expect(s.registered).toEqual(["VIP"]);
  });
});

describe("OrderTagsService first use of a new tag", () => {
  it("stores one spelling when two orders use a new tag in different case at the same time", async () => {
    const s = store({ o1: [], o2: [] });
    const svc = new OrderTagsService(s.port);
    await Promise.all([svc.set("o1", ["VIP"]), svc.set("o2", ["vip"])]);
    expect(s.orders.o1[0]).toBe(s.orders.o2[0]);
  });
});

describe("OrderTagsService.preview", () => {
  it("returns current and canonical tags without writing", async () => {
    const s = store({ o1: ["old"] }, ["VIP"]);
    const out = await new OrderTagsService(s.port).preview("o1", ["vip", " late  ship "]);
    expect(out).toEqual({ state: "OK", before: ["old"], after: ["VIP", "late ship"] });
    expect(s.orders.o1).toEqual(["old"]);
    expect(s.registered).toEqual(["VIP"]);
  });

  it("reports an unknown order", async () => {
    expect(await new OrderTagsService(store({}).port).preview("x", [])).toEqual({ state: "NOT_FOUND" });
  });
});
