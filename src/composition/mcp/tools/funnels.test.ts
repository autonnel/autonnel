import { describe, it, expect, vi, beforeEach } from "vitest";

const state = vi.hoisted(() => ({
  funnels: { list: vi.fn(), get: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn(), previewTags: vi.fn(async () => [] as unknown[]) },
  tagOverview: vi.fn(),
  createWithDefaults: vi.fn(),
  db: { funnel: { findUnique: vi.fn(), findMany: vi.fn() }, page: { findMany: vi.fn() } },
}));

vi.mock("@/composition/make-funnel-dashboard", () => ({
  makeFunnelDashboard: () => ({ funnels: state.funnels }),
}));
vi.mock("@/composition/make-tags", () => ({ makeTags: () => ({ overview: state.tagOverview }) }));
vi.mock("@/composition/create-funnel-with-defaults", () => ({
  createFunnelWithDefaults: state.createWithDefaults,
}));
vi.mock("@/lib/dashboard/funnels-data", () => ({ loadFunnelViewUrl: async (id: string) => `https://shop.com/entry-of-${id}` }));
vi.mock("@/composition/authoring-runtime", () => ({
  authoringDepsFromLocals: () => ({ db: state.db }),
}));

import { funnelTools } from "./funnels";
import { FunnelNotFoundError } from "@/modules/funnel-dashboard/application/manage-funnels.service";
import { McpRequestError } from "../tool-errors";

const ctx = { locals: {} };
const byName = (name: string) => {
  const tool = funnelTools().find((t) => t.name === name);
  if (!tool) throw new Error(`no tool ${name}`);
  return tool;
};

beforeEach(() => vi.clearAllMocks());

describe("funnelTools descriptors", () => {
  it("exposes the funnel tools", () => {
    expect(funnelTools().map((t) => t.name).sort()).toEqual([
      "create_funnel",
      "delete_funnel",
      "get_funnel",
      "list_funnels",
      "list_tag_keys",
      "update_funnel",
    ]);
  });

  it("marks the three mutations as write tools and requires FUNNELS throughout", () => {
    expect(funnelTools().filter((t) => t.writeAccess).map((t) => t.name).sort()).toEqual([
      "create_funnel",
      "delete_funnel",
      "update_funnel",
    ]);
    expect(funnelTools().every((t) => t.requiredFeature === "FUNNELS")).toBe(true);
  });
});

describe("list_funnels", () => {
  it("returns summaries with a step count and paginates in memory", async () => {
    state.funnels.list.mockResolvedValue([
      { id: "f1", name: "A", description: null, createdAt: new Date(0), updatedAt: new Date(0) },
      { id: "f2", name: "B", description: "d", createdAt: new Date(0), updatedAt: new Date(0) },
    ]);
    // Batched: one findMany for the whole page's steps, not one findUnique per funnel.
    state.db.funnel.findMany.mockResolvedValue([{ id: "f1", steps: [{ stepSlug: "lp", pageId: "p1" }] }]);
    const out: any = await byName("list_funnels").handler({ page: 1, limit: 1 }, ctx);
    expect(state.db.funnel.findMany).toHaveBeenCalledWith({
      where: { id: { in: ["f1"] } },
      select: { id: true, steps: true },
    });
    expect(state.db.funnel.findUnique).not.toHaveBeenCalled();
    expect(out.funnels).toHaveLength(1);
    expect(out.funnels[0]).toMatchObject({ id: "f1", name: "A", stepCount: 1 });
    expect(out.pagination).toEqual({ page: 1, limit: 1, total: 2, totalPages: 2 });
  });

  it("defaults a funnel's step count to 0 when its steps row is missing from the batch", async () => {
    state.funnels.list.mockResolvedValue([
      { id: "f1", name: "A", description: null, createdAt: new Date(0), updatedAt: new Date(0) },
    ]);
    state.db.funnel.findMany.mockResolvedValue([]);
    const out: any = await byName("list_funnels").handler({}, ctx);
    expect(out.funnels[0]).toMatchObject({ id: "f1", stepCount: 0 });
  });
});

describe("get_funnel", () => {
  it("returns steps in array order with the referenced page's own type", async () => {
    state.funnels.get.mockResolvedValue({
      id: "f1", name: "A", description: null, createdAt: new Date(0), updatedAt: new Date(0),
    });
    state.db.funnel.findUnique.mockResolvedValue({
      id: "f1",
      steps: [
        { stepSlug: "lp", pageId: "p1" },
        { stepSlug: "co", pageId: "p2" },
      ],
    });
    state.db.page.findMany.mockResolvedValue([
      { id: "p2", slug: "checkout", name: "Checkout", type: "checkout", status: "PUBLISHED" },
      { id: "p1", slug: "lp", name: "LP", type: "custom", status: "PUBLISHED" },
    ]);
    const out: any = await byName("get_funnel").handler({ funnelId: "f1" }, ctx);
    expect(out.steps.map((s: any) => s.stepSlug)).toEqual(["lp", "co"]);
    expect(out.steps[0].page).toMatchObject({ id: "p1", type: "custom" });
    expect(out.steps[1].page).toMatchObject({ id: "p2", type: "checkout" });
    expect(out.steps[0]).not.toHaveProperty("order");
    expect(out.steps[0]).not.toHaveProperty("pageType");
  });

  it("keeps a step whose page was deleted, with page null", async () => {
    state.funnels.get.mockResolvedValue({
      id: "f1", name: "A", description: null, createdAt: new Date(0), updatedAt: new Date(0),
    });
    state.db.funnel.findUnique.mockResolvedValue({
      id: "f1", steps: [{ stepSlug: "gone", pageId: "dead" }],
    });
    state.db.page.findMany.mockResolvedValue([]);
    const out: any = await byName("get_funnel").handler({ funnelId: "f1" }, ctx);
    expect(out.steps).toEqual([{ stepSlug: "gone", pageId: "dead", page: null }]);
  });

  it("reports the entry step slug used for /n/{funnelId}/{stepSlug}", async () => {
    state.funnels.get.mockResolvedValue({
      id: "f1", name: "A", description: null, createdAt: new Date(0), updatedAt: new Date(0),
    });
    state.db.funnel.findUnique.mockResolvedValue({
      id: "f1", steps: [{ stepSlug: "lp", pageId: "p1" }],
    });
    state.db.page.findMany.mockResolvedValue([
      { id: "p1", slug: "lp", name: "LP", type: "custom", status: "PUBLISHED" },
    ]);
    const out: any = await byName("get_funnel").handler({ funnelId: "f1" }, ctx);
    expect(out.entryStepSlug).toBe("lp");
  });
});

describe("create_funnel", () => {
  it("goes through createFunnelWithDefaults so thankyou/error steps get added", async () => {
    state.createWithDefaults.mockResolvedValue({
      id: "f9", name: "New", description: null, createdAt: new Date(0), updatedAt: new Date(0),
    });
    const out: any = await byName("create_funnel").handler({ name: "New" }, ctx);
    expect(state.createWithDefaults).toHaveBeenCalledWith({
      name: "New",
      description: undefined,
      locals: ctx.locals,
    });
    expect(out.id).toBe("f9");
  });
});

describe("update_funnel", () => {
  it("passes only the provided fields", async () => {
    state.funnels.update.mockResolvedValue({
      id: "f1", name: "Renamed", description: null, createdAt: new Date(0), updatedAt: new Date(0),
    });
    await byName("update_funnel").handler({ funnelId: "f1", name: "Renamed" }, ctx);
    expect(state.funnels.update).toHaveBeenCalledWith("f1", { name: "Renamed" });
  });
});

describe("delete_funnel", () => {
  it("calls remove, not delete", async () => {
    state.funnels.remove.mockResolvedValue(undefined);
    const out: any = await byName("delete_funnel").handler({ funnelId: "f1" }, ctx);
    expect(state.funnels.remove).toHaveBeenCalledWith("f1");
    expect(out).toEqual({ deleted: true, funnelId: "f1" });
  });
});

describe("tags", () => {
  it("both write tools state the tag limits", () => {
    for (const name of ["create_funnel", "update_funnel"]) {
      expect(byName(name).description).toContain("at most 32 characters");
      expect(byName(name).description).not.toContain("${");
    }
  });

  it("update_funnel forwards tags and returns them", async () => {
    state.funnels.update.mockResolvedValue({
      id: "f1", name: "A", description: null, tags: ["x"], createdAt: new Date(0), updatedAt: new Date(0),
    });
    const out: any = await byName("update_funnel").handler({ funnelId: "f1", tags: ["x"] }, ctx);
    expect(state.funnels.update).toHaveBeenCalledWith("f1", { tags: ["x"] });
    expect(out.tags).toEqual(["x"]);
  });

  it("create_funnel forwards tags", async () => {
    state.createWithDefaults.mockResolvedValue({
      id: "f9", name: "New", description: null, tags: ["vip"], createdAt: new Date(0), updatedAt: new Date(0),
    });
    const out: any = await byName("create_funnel").handler({ name: "New", tags: ["vip"] }, ctx);
    expect(state.createWithDefaults).toHaveBeenCalledWith({ name: "New", description: undefined, tags: ["vip"], locals: ctx.locals });
    expect(out.tags).toEqual(["vip"]);
  });
});

describe("attributes", () => {
  const row = { id: "f1", name: "A", description: null, tags: [], attributes: { Project: ["A"] }, createdAt: new Date(0), updatedAt: new Date(0) };

  it("update_funnel forwards attributes and returns them", async () => {
    state.funnels.update.mockResolvedValue(row);
    const out: any = await byName("update_funnel").handler({ funnelId: "f1", attributes: { Project: ["A"] } }, ctx);
    expect(state.funnels.update).toHaveBeenCalledWith("f1", { attributes: { Project: ["A"] } });
    expect(out.attributes).toEqual({ Project: ["A"] });
  });

  it("create_funnel forwards attributes", async () => {
    state.createWithDefaults.mockResolvedValue(row);
    await byName("create_funnel").handler({ name: "New", attributes: { Project: ["A"] } }, ctx);
    expect(state.createWithDefaults).toHaveBeenCalledWith(expect.objectContaining({ name: "New", attributes: { Project: ["A"] } }));
  });

  it("list_tag_keys returns keys with their values", async () => {
    state.tagOverview.mockResolvedValue([
      { id: "k1", name: "Project", multi: false, requiredOn: ["funnel"], isDefault: false, appliesTo: ["funnel", "ad_account"], values: [{ id: "v1", value: "A", counts: { funnel: 2, order: 0, ad_account: 1 } }] },
    ]);
    expect(await byName("list_tag_keys").handler({}, ctx)).toEqual({
      keys: [{ key: "Project", multi: false, requiredOn: ["funnel"], required: true, restricted: false, appliesTo: ["funnel", "ad_account"], values: ["A"] }],
    });
  });
});

describe("funnel previews", () => {
  const current = { id: "f1", name: "A", description: "old", tags: ["x"], createdAt: new Date(0), updatedAt: new Date(0) };

  it("update_funnel lists only the provided fields that change", async () => {
    state.funnels.get.mockResolvedValue(current);
    state.db.funnel.findUnique.mockResolvedValue({ id: "f1", steps: [] });
    state.funnels.previewTags.mockResolvedValueOnce([{ field: "tags", before: "x", after: "Y, z" }]);
    const out = await byName("update_funnel").preview!(
      { funnelId: "f1", name: "A", description: null, tags: [" Y ", "z", "y"] },
      ctx,
    );
    expect(out.changes).toEqual([
      { field: "description", before: "old", after: null },
      { field: "tags", before: "x", after: "Y, z" },
    ]);
    expect(state.funnels.update).not.toHaveBeenCalled();
  });

  it("delete_funnel notes the name and step count", async () => {
    state.funnels.get.mockResolvedValue(current);
    state.db.funnel.findUnique.mockResolvedValue({ id: "f1", steps: [{ stepSlug: "a", pageId: "p" }, { stepSlug: "b", pageId: "q" }] });
    expect(await byName("delete_funnel").preview!({ funnelId: "f1" }, ctx)).toEqual({
      changes: [],
      note: 'Deletes funnel "A" with 2 steps. Pages are kept.',
    });
    expect(state.funnels.remove).not.toHaveBeenCalled();
  });

  it("throws the handler's not-found message", async () => {
    state.funnels.get.mockRejectedValue(new FunnelNotFoundError("nope"));
    for (const name of ["update_funnel", "delete_funnel"]) {
      const err = await byName(name).preview!({ funnelId: "nope", name: "n" }, ctx).catch((e) => e);
      expect(err).toBeInstanceOf(McpRequestError);
      expect(err.message).toBe("Funnel not found: nope");
    }
  });
});

describe("funnel URL", () => {
  const url = { domainId: "d1", domain: "shop.com", path: "sale" };
  const row = { id: "f1", name: "A", description: null, tags: [], url, createdAt: new Date(0), updatedAt: new Date(0) };

  it("is returned as domain and path, with the address in use on get_funnel", async () => {
    state.funnels.get.mockResolvedValue(row);
    state.db.funnel.findUnique.mockResolvedValue({ id: "f1", steps: [] });
    const out: any = await byName("get_funnel").handler({ funnelId: "f1" }, ctx);
    expect(out.url).toEqual({ domain: "shop.com", path: "sale", followsPage: false });
    expect(out.entryUrl).toBe("https://shop.com/entry-of-f1");
  });

  it("is passed on when creating, setting and clearing", async () => {
    const tool = byName("update_funnel");
    state.createWithDefaults.mockResolvedValue(row);
    await byName("create_funnel").handler({ name: "A", url: { domain: "shop.com", path: "sale" } }, ctx);
    expect(state.createWithDefaults).toHaveBeenCalledWith(expect.objectContaining({ url: { domain: "shop.com", path: "sale" } }));
    state.funnels.update.mockResolvedValue({ ...row, url: null });
    await tool.handler(tool.inputSchema.parse({ funnelId: "f1", url: null }), ctx);
    expect(state.funnels.update).toHaveBeenLastCalledWith("f1", { url: null });
    expect(() => tool.inputSchema.parse({ funnelId: "f1", url: "https://shop.com/sale" })).toThrow();
  });

  it("shows the change of address in the preview", async () => {
    state.funnels.get.mockResolvedValue(row);
    state.db.funnel.findUnique.mockResolvedValue({ id: "f1", steps: [] });
    expect(await byName("update_funnel").preview!({ funnelId: "f1", url: { domain: "shop.com", path: "/new" } }, ctx)).toEqual({
      changes: [{ field: "url", before: "https://shop.com/sale", after: "https://shop.com/new" }],
    });
  });

  it("reports a refused address to the caller", async () => {
    const { FunnelUrlError } = await import("@/lib/funnels/funnel-url-path");
    const { userFacingToolMessage } = await import("../user-facing-error");
    expect(userFacingToolMessage(new FunnelUrlError(409, "taken"))).toBe("taken");
  });
});
