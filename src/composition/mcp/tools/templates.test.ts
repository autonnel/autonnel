import { describe, it, expect, vi, beforeEach } from "vitest";

const state = vi.hoisted(() => ({
  registry: [
    {
      value: "LP_SKINCARE",
      label: "Landing Page · Skincare",
      subtitle: "Cream-focused cosmetics funnel LP",
      section: "funnel",
      defaultPageType: "CUSTOM",
      defaultSlug: "lp-skincare",
      generator: () => ({ root: { props: {} }, content: [{ type: "HeroPanel", props: {} }], zones: {} }),
    },
    {
      value: "ERROR",
      label: "Error Page",
      subtitle: "Payment error handling",
      section: "utility",
      defaultPageType: "ERROR",
      generator: () => ({ root: { props: {} }, content: [], zones: {} }),
    },
  ],
  pageTemplates: { list: vi.fn(async (): Promise<unknown[]> => []), get: vi.fn(), saveFromPage: vi.fn(), delete: vi.fn() },
  perms: new Set<string>(["PAGES", "PAGES_DELETE"]),
}));

vi.mock("@/composition/make-authoring", () => ({
  makeAuthoring: () => ({ pageTemplates: state.pageTemplates }),
}));
vi.mock("@/composition/authoring-runtime", () => ({ authoringDepsFromLocals: () => ({}) }));
vi.mock("@/modules/identity/published/principal", () => ({
  requireFeature: (key: string) => {
    if (!state.perms.has(key)) throw new Error(`Forbidden: ${key}`);
  },
  getPrincipal: () => ({ kind: "apiClient", apiKeyId: "k1", userId: "owner-1" }),
}));

vi.mock("@/lib/templates/registry", () => ({
  TEMPLATE_REGISTRY: state.registry,
  getTemplateByValue: (v: string) => state.registry.find((t) => t.value === v),
  getTemplateData: (v: string) => state.registry.find((t) => t.value === v)?.generator(),
}));

import { pageTemplateTools } from "./templates";

const ctx = { locals: {} };
const byName = (name: string) => {
  const tool = pageTemplateTools().find((t) => t.name === name);
  if (!tool) throw new Error(`no tool ${name}`);
  return tool;
};

beforeEach(() => vi.clearAllMocks());

describe("pageTemplateTools", () => {
  it("exposes the read tools under PAGES and the two write tools", () => {
    expect(pageTemplateTools().map((t) => t.name).sort()).toEqual([
      "delete_template",
      "get_template",
      "list_templates",
      "save_page_as_template",
    ]);
    for (const name of ["get_template", "list_templates"]) {
      expect(byName(name).writeAccess).toBe(false);
      expect(byName(name).requiredFeature).toBe("PAGES");
    }
  });

  it("maps registry fields onto the API field names and omits content", async () => {
    const out: any = await byName("list_templates").handler({}, ctx);
    expect(out.count).toBe(2);
    expect(out.templates[0]).toEqual({
      key: "LP_SKINCARE",
      name: "Landing Page · Skincare",
      description: "Cream-focused cosmetics funnel LP",
      pageType: "CUSTOM",
      section: "funnel",
      defaultSlug: "lp-skincare",
      source: "builtin",
    });
    expect(out.templates[0]).not.toHaveProperty("data");
    expect(out.templates[0]).not.toHaveProperty("editorType");
  });

  it("filters by pageType case-insensitively", async () => {
    const out: any = await byName("list_templates").handler({ pageType: "error" }, ctx);
    expect(out.templates.map((t: any) => t.key)).toEqual(["ERROR"]);
  });

  it("returns the full Puck JSON for one template", async () => {
    const out: any = await byName("get_template").handler({ key: "LP_SKINCARE" }, ctx);
    expect(out.key).toBe("LP_SKINCARE");
    expect(out.pageType).toBe("CUSTOM");
    expect(out.data.content).toEqual([{ type: "HeroPanel", props: {} }]);
  });

  it("rejects an unknown template key with a message naming it", async () => {
    await expect(byName("get_template").handler({ key: "NOPE" }, ctx)).rejects.toThrow(/NOPE/);
  });
});

const saved = {
  id: "t1",
  name: "V1104",
  pageType: "CHECKOUT",
  defaultSlug: "rovelia-checkout",
  createdAt: new Date("2026-11-27T00:00:00Z"),
  createdBy: "Alice",
};

describe("saved templates", () => {
  it("lists saved templates after built-ins with source markers", async () => {
    state.pageTemplates.list.mockResolvedValue([saved]);
    const res = (await byName("list_templates").handler({}, ctx)) as { templates: Array<Record<string, unknown>> };
    const last = res.templates[res.templates.length - 1];
    expect(last).toMatchObject({ key: "custom:t1", name: "V1104", pageType: "CHECKOUT", source: "saved", createdBy: "Alice" });
    expect(res.templates[0]).toMatchObject({ key: "LP_SKINCARE", source: "builtin" });
  });

  it("filters saved templates by pageType too", async () => {
    state.pageTemplates.list.mockResolvedValue([saved]);
    const res = (await byName("list_templates").handler({ pageType: "upsell" }, ctx)) as { templates: Array<{ key: string }> };
    expect(res.templates.some((t) => t.key === "custom:t1")).toBe(false);
  });

  it("get_template returns a saved template's data", async () => {
    state.pageTemplates.get.mockResolvedValue({ ...saved, body: { draftData: { d: 1 }, settings: null, meta: null, planContent: null } });
    const res = (await byName("get_template").handler({ key: "custom:t1" }, ctx)) as { data: unknown; key: string };
    expect(state.pageTemplates.get).toHaveBeenCalledWith("t1");
    expect(res).toMatchObject({ key: "custom:t1", data: { d: 1 } });
  });

  it("save_page_as_template requires PAGES and credits the key owner", async () => {
    const tool = byName("save_page_as_template");
    expect(tool.requiredFeature).toBe("PAGES");
    expect(tool.writeAccess).toBe(true);
    state.pageTemplates.saveFromPage.mockResolvedValue(saved);
    const res = (await tool.handler({ pageId: "p1", name: "X" }, ctx)) as { key: string };
    expect(state.pageTemplates.saveFromPage).toHaveBeenCalledWith("p1", "X", "owner-1");
    expect(res.key).toBe("custom:t1");
  });

  it("delete_template requires PAGES_DELETE and rejects built-in keys", async () => {
    const tool = byName("delete_template");
    expect(tool.requiredFeature).toBe("PAGES_DELETE");
    await expect(tool.handler({ key: "CHECKOUT" }, ctx)).rejects.toThrow("Only saved templates (custom:...) can be deleted");
    await tool.handler({ key: "custom:t1" }, ctx);
    expect(state.pageTemplates.delete).toHaveBeenCalledWith("t1");
  });
});

describe("delete_template permissions", () => {
  it("also requires PAGES", async () => {
    state.perms = new Set(["PAGES_DELETE"]);
    await expect(byName("delete_template").handler({ key: "custom:t1" }, ctx)).rejects.toThrow("Forbidden: PAGES");
    expect(state.pageTemplates.delete).not.toHaveBeenCalled();
    state.perms = new Set(["PAGES", "PAGES_DELETE"]);
  });
});
