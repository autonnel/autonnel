import { describe, expect, it } from "vitest";
import { memoryFunnelTags } from "@/modules/funnel-dashboard/application/testing";
import { TagValidationError } from "@/lib/funnels/tags";
import { OrderTagsService, type OrderTagPort } from "./order-tags.service";

function store(orders: Record<string, string[]>, multi = true) {
  const tags = memoryFunnelTags(Object.fromEntries(Object.entries(orders).map(([id, name]) => [id, { name, Reason: ["r"] }])));
  const port: OrderTagPort = {
    ...tags,
    change: async (ids, key, { add, remove }) => {
      for (const id of ids) {
        const kept = (tags.held.get(id)?.[key] ?? []).filter((t) => !remove.includes(t.toLowerCase()));
        await tags.set(id, { [key]: [...kept, ...add] });
      }
    },
    existing: async (ids) => new Set(ids.filter((id) => id in orders)),
    optionGroups: async () => [{ key: "name", single: false, options: [{ value: "VIP" }] }],
    keys: async () => [{ id: "k", name: "name", multi, requiredOn: [], isDefault: true, appliesTo: ["order"] }],
  };
  return { port, namesOf: (id: string) => tags.held.get(id)?.name ?? [], held: tags.held };
}

describe("OrderTagsService.set", () => {
  it("replaces the default key and keeps the others", async () => {
    const s = store({ o1: ["old"] });
    const out = await new OrderTagsService(s.port).set("o1", ["vip", " late  ship "]);
    expect(out).toEqual({ state: "OK", tags: ["vip", "late ship"], attributes: { name: ["vip", "late ship"], Reason: ["r"] } });
  });

  it("sets other keys through setAttributes", async () => {
    const s = store({ o1: ["old"] });
    expect(await new OrderTagsService(s.port).setAttributes("o1", { Reason: ["x"] })).toEqual({
      state: "OK", tags: ["old"], attributes: { name: ["old"], Reason: ["x"] },
    });
    expect(await new OrderTagsService(s.port).setAttributes("nope", {})).toEqual({ state: "NOT_FOUND" });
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
      "at most 20 tags",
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
    expect(s.namesOf("o1")).toEqual(["a", "x"]);
    expect(s.namesOf("o2")).toEqual(full);
  });

  it("does not count an order that already has the tag as skipped", async () => {
    const s = store({ o1: ["X"] });
    const out = await new OrderTagsService(s.port).bulk({ orderIds: ["o1"], add: ["x"] });
    expect(out).toEqual({ updated: ["o1"], skipped: [] });
    expect(s.namesOf("o1")).toEqual(["X"]);
  });

  it("removes case-insensitively", async () => {
    const s = store({ o1: ["VIP", "b"] });
    await new OrderTagsService(s.port).bulk({ orderIds: ["o1"], remove: ["vip"] });
    expect(s.namesOf("o1")).toEqual(["b"]);
  });

  it("changes nothing when a key with one value would get a second one", async () => {
    const s = store({ o1: [], o2: ["b"] }, false);
    await expect(new OrderTagsService(s.port).bulk({ orderIds: ["o1", "o2"], add: ["x"] })).rejects.toThrow('"name" takes one value');
    expect(s.namesOf("o1")).toEqual([]);
  });

  it("keeps a tag that is both removed and added", async () => {
    const s = store({ o1: ["x", "b"] });
    await new OrderTagsService(s.port).bulk({ orderIds: ["o1"], add: ["x"], remove: ["x", "b"] });
    expect(s.namesOf("o1")).toEqual(["x"]);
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

describe("OrderTagsService.preview", () => {
  it("returns current and new tags without writing", async () => {
    const s = store({ o1: ["old"] });
    expect(await new OrderTagsService(s.port).preview("o1", ["vip"])).toEqual({ state: "OK", before: ["old"], after: ["vip"] });
    expect(s.namesOf("o1")).toEqual(["old"]);
  });

  it("reports an unknown order", async () => {
    expect(await new OrderTagsService(store({}).port).preview("x", [])).toEqual({ state: "NOT_FOUND" });
  });
});

describe("OrderTagsService filters", () => {
  it("lists the default key's values and parses filter terms", async () => {
    const svc = new OrderTagsService(store({}).port);
    expect(await svc.list()).toEqual(["VIP"]);
    expect(await svc.terms(["name:vip", "late"])).toEqual([{ key: "name", value: "vip" }, { key: null, value: "late" }]);
  });
});
