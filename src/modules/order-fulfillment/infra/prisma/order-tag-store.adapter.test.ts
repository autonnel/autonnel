import { describe, it, expect } from "vitest";
import { PrismaOrderTagStoreAdapter } from "./order-tag-store.adapter";

describe("PrismaOrderTagStoreAdapter.setTags", () => {
  it("keeps the order's updatedAt so tag edits do not look like order changes", async () => {
    const at = new Date("2026-11-01T00:00:00.000Z");
    const updates: unknown[] = [];
    const db = {
      order: {
        findMany: async () => [],
        findFirst: async () => ({ updatedAt: at }),
        updateMany: async (args: unknown) => {
          updates.push(args);
          return { count: 1 };
        },
      },
      orderTag: { findMany: async () => [], createMany: async () => ({ count: 0 }) },
    };
    await new PrismaOrderTagStoreAdapter(db as never).setTags("o1", ["VIP"]);
    expect(updates).toEqual([{ where: { id: "o1" }, data: { tags: ["VIP"], updatedAt: at } }]);
  });
});
