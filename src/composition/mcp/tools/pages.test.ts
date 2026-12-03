import { describe, it, expect, vi, beforeEach } from "vitest";
import { McpRequestError } from "../tool-errors";

const state = vi.hoisted(() => ({
  pageDashboard: {
    list: vi.fn(),
    get: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    listDomains: vi.fn(),
  },
  funnelComposing: {
    checkoutDomainIds: vi.fn(),
    assertCanAddNewPage: vi.fn(),
    addStep: vi.fn(),
  },
  templateData: { root: { props: {} }, content: [], zones: {} },
  pageTemplates: { get: vi.fn() },
  perms: new Set<string>(["PAGES", "PAGES_CREATE"]),
}));

vi.mock("@/composition/make-authoring", () => ({
  makeAuthoring: () => ({
    pageDashboard: state.pageDashboard,
    pageTemplates: state.pageTemplates,
    funnelComposing: state.funnelComposing,
  }),
}));
vi.mock("@/composition/authoring-runtime", () => ({
  authoringDepsFromLocals: () => ({}),
}));
vi.mock("@/composition/make-commerce-gateway", () => ({
  readSellingMarkets: async () => [{ currencyCode: "EUR", countryCode: "DE" }],
}));
vi.mock("@/lib/templates/registry", () => ({
  getTemplateData: vi.fn(() => state.templateData),
}));
vi.mock("@/modules/identity/published/principal", () => ({
  requireFeature: (key: string) => {
    if (!state.perms.has(key)) throw new Error(`Forbidden: ${key}`);
  },
}));

import { pageTools } from "./pages";
import { getTemplateData } from "@/lib/templates/registry";

const ctx = { locals: {} };
const byName = (name: string) => {
  const tool = pageTools().find((t) => t.name === name);
  if (!tool) throw new Error(`no tool ${name}`);
  return tool;
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("pageTools descriptors", () => {
  it("exposes exactly the four page tools", () => {
    expect(pageTools().map((t) => t.name).sort()).toEqual([
      "create_page",
      "get_page",
      "list_pages",
      "update_page",
    ]);
  });

  it("marks only the mutations as write tools; create_page needs PAGES_CREATE, the rest PAGES", () => {
    const write = pageTools().filter((t) => t.writeAccess).map((t) => t.name).sort();
    expect(write).toEqual(["create_page", "update_page"]);
    expect(byName("create_page").requiredFeature).toBe("PAGES_CREATE");
    expect(pageTools().filter((t) => t.name !== "create_page").every((t) => t.requiredFeature === "PAGES")).toBe(true);
  });

  it("create_page also requires PAGES itself", async () => {
    state.perms = new Set(["PAGES_CREATE"]);
    try {
      await expect(byName("create_page").handler({ name: "A", slug: "a", type: "custom" }, ctx)).rejects.toThrow("Forbidden: PAGES");
      expect(state.pageDashboard.create).not.toHaveBeenCalled();
    } finally {
      state.perms = new Set(["PAGES", "PAGES_CREATE"]);
    }
  });
});

describe("list_pages", () => {
  it("returns items with pagination and clamps limit to 100", async () => {
    state.pageDashboard.list.mockResolvedValue({
      items: [{ id: "p1", name: "LP", slug: "lp", type: "custom", status: "PUBLISHED", editorType: "PUCK", domains: [] }],
      total: 1,
      page: 1,
      perPage: 100,
      totalPages: 1,
      bindings: [{ pageId: "p1", funnelId: "f1", funnelName: "F" }],
    });
    const out: any = await byName("list_pages").handler({ limit: 500 }, ctx);
    expect(state.pageDashboard.list).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, perPage: 100 }),
    );
    expect(out.pages[0].id).toBe("p1");
    expect(out.pages[0].funnels).toEqual([{ funnelId: "f1", funnelName: "F" }]);
    expect(out.pagination).toEqual({ page: 1, limit: 100, total: 1, totalPages: 1 });
  });

  it("normalizes an uppercase type filter to lowercase", async () => {
    state.pageDashboard.list.mockResolvedValue({
      items: [], total: 0, page: 1, perPage: 20, totalPages: 1, bindings: [],
    });
    await byName("list_pages").handler({ type: "CHECKOUT" }, ctx);
    expect(state.pageDashboard.list).toHaveBeenCalledWith(
      expect.objectContaining({ type: "checkout" }),
    );
  });
});

describe("get_page", () => {
  it("returns the page with its draft and published data", async () => {
    state.pageDashboard.get.mockResolvedValue({
      id: "p1", name: "LP", slug: "lp", type: "custom", status: "DRAFT", editorType: "PUCK",
      templateName: "LP_SKINCARE", draftData: { content: [] }, publishedData: null,
      htmlContent: null, draftHtml: null, meta: { title: "LP" }, publishedAt: null, domains: [],
    });
    const out: any = await byName("get_page").handler({ pageId: "p1" }, ctx);
    expect(state.pageDashboard.get).toHaveBeenCalledWith("p1");
    expect(out.id).toBe("p1");
    expect(out.draftData).toEqual({ content: [] });
    expect(out.publishedData).toBeNull();
  });
});

describe("create_page", () => {
  it("normalizes an uppercase type and defaults editorType to PUCK", async () => {
    state.pageDashboard.create.mockResolvedValue({ id: "p2", slug: "co", type: "checkout", domains: [] });
    await byName("create_page").handler({ name: "CO", slug: "co", type: "CHECKOUT" }, ctx);
    expect(state.pageDashboard.create).toHaveBeenCalledWith(
      expect.objectContaining({ name: "CO", slug: "co", type: "checkout", editorType: "PUCK" }),
    );
  });

  it("seeds draftData from the template when templateKey is given", async () => {
    state.pageDashboard.create.mockResolvedValue({ id: "p3", slug: "lp", type: "custom", domains: [] });
    await byName("create_page").handler(
      { name: "LP", slug: "lp", type: "custom", templateKey: "LP_SKINCARE" },
      ctx,
    );
    expect(getTemplateData).toHaveBeenCalledWith("LP_SKINCARE");
    expect(state.pageDashboard.create).toHaveBeenCalledWith(
      expect.objectContaining({ templateName: "LP_SKINCARE", draftData: state.templateData }),
    );
  });

  it("prefers an explicit draftData over the template", async () => {
    state.pageDashboard.create.mockResolvedValue({ id: "p4", slug: "lp2", type: "custom", domains: [] });
    const draftData = { root: { props: {} }, content: [{ type: "HeroPanel", props: {} }] };
    await byName("create_page").handler(
      { name: "LP2", slug: "lp2", type: "custom", templateKey: "LP_SKINCARE", draftData },
      ctx,
    );
    expect(state.pageDashboard.create).toHaveBeenCalledWith(
      expect.objectContaining({ draftData }),
    );
  });

  it("rejects an unknown page type through the schema", () => {
    const parsed = byName("create_page").inputSchema.safeParse({
      name: "X", slug: "x", type: "LANDING",
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects htmlContent through the schema (pageDashboard.create has no such field)", () => {
    const parsed = byName("create_page").inputSchema.safeParse({
      name: "X", slug: "x", type: "custom", htmlContent: "<div>hi</div>",
    });
    expect(parsed.success).toBe(false);
  });
});

describe("update_page", () => {
  beforeEach(() => {
    state.pageDashboard.get.mockResolvedValue({ id: "p1", editorType: "PUCK" });
  });

  it("writes to draft without publishing by default", async () => {
    state.pageDashboard.update.mockResolvedValue({ id: "p1", slug: "lp", status: "DRAFT", domains: [] });
    await byName("update_page").handler({ pageId: "p1", draftData: { content: [] } }, ctx);
    expect(state.pageDashboard.update).toHaveBeenCalledWith("p1", { draftData: { content: [] } });
  });

  it("promotes draft to live when publish is true", async () => {
    state.pageDashboard.update.mockResolvedValue({ id: "p1", slug: "lp", status: "PUBLISHED", domains: [] });
    await byName("update_page").handler({ pageId: "p1", publish: true }, ctx);
    expect(state.pageDashboard.update).toHaveBeenCalledWith("p1", { status: "PUBLISHED" });
  });

  it("applies content edits and the publish flag in one call", async () => {
    state.pageDashboard.update.mockResolvedValue({ id: "p1", slug: "lp", status: "PUBLISHED", domains: [] });
    await byName("update_page").handler({ pageId: "p1", name: "New", publish: true }, ctx);
    expect(state.pageDashboard.update).toHaveBeenCalledWith("p1", {
      name: "New",
      status: "PUBLISHED",
    });
  });

  it("does not send a status key when publish is false", async () => {
    state.pageDashboard.update.mockResolvedValue({ id: "p1", slug: "lp", status: "DRAFT", domains: [] });
    await byName("update_page").handler({ pageId: "p1", publish: false, name: "N" }, ctx);
    expect(state.pageDashboard.update).toHaveBeenCalledWith("p1", { name: "N" });
  });

  it("rejects htmlContent on a PUCK page instead of writing a column nothing renders", async () => {
    await expect(
      byName("update_page").handler({ pageId: "p1", htmlContent: "<h1>hi</h1>" }, ctx),
    ).rejects.toThrow(/editorType PUCK; use draftData/);
    expect(state.pageDashboard.update).not.toHaveBeenCalled();
  });

  it("rejects draftData on an HTML page", async () => {
    state.pageDashboard.get.mockResolvedValue({ id: "p1", editorType: "HTML" });
    await expect(
      byName("update_page").handler({ pageId: "p1", draftData: { content: [] }, publish: true }, ctx),
    ).rejects.toThrow(/editorType HTML; use htmlContent/);
    expect(state.pageDashboard.update).not.toHaveBeenCalled();
  });

  it("accepts htmlContent on an HTML page", async () => {
    state.pageDashboard.get.mockResolvedValue({ id: "p1", editorType: "HTML" });
    state.pageDashboard.update.mockResolvedValue({ id: "p1", slug: "lp", status: "PUBLISHED", domains: [] });
    await byName("update_page").handler({ pageId: "p1", htmlContent: "<h1>hi</h1>", publish: true }, ctx);
    expect(state.pageDashboard.update).toHaveBeenCalledWith("p1", {
      htmlContent: "<h1>hi</h1>",
      status: "PUBLISHED",
    });
  });

  it("accepts htmlContent on a GRAPESJS page", async () => {
    state.pageDashboard.get.mockResolvedValue({ id: "p1", editorType: "GRAPESJS" });
    state.pageDashboard.update.mockResolvedValue({ id: "p1", slug: "lp", status: "DRAFT", domains: [] });
    await byName("update_page").handler({ pageId: "p1", htmlContent: "<h1>hi</h1>" }, ctx);
    expect(state.pageDashboard.update).toHaveBeenCalledWith("p1", { htmlContent: "<h1>hi</h1>" });
  });

  it("treats a legacy blank editorType as PUCK", async () => {
    state.pageDashboard.get.mockResolvedValue({ id: "p1", editorType: "" });
    await expect(
      byName("update_page").handler({ pageId: "p1", htmlContent: "<h1>hi</h1>" }, ctx),
    ).rejects.toThrow(/editorType PUCK/);
  });
});

describe("page domains", () => {
  const domainRow = { id: "d1", host: "a.example.com", isPrimary: true, isDefault: true, attachedAt: new Date() };
  const pageRow = {
    id: "p1",
    name: "P",
    slug: "p",
    type: "custom",
    status: "DRAFT",
    editorType: "PUCK",
    templateName: null,
    draftData: null,
    publishedData: null,
    htmlContent: null,
    draftHtml: null,
    meta: null,
    publishedAt: null,
    domains: [domainRow],
  };

  it("create_page passes domainIds to the service", async () => {
    state.pageDashboard.create.mockResolvedValue(pageRow);
    await byName("create_page").handler(
      { name: "P", slug: "p", type: "custom", domainIds: ["d1", "d2"] },
      ctx,
    );
    expect(state.pageDashboard.create).toHaveBeenCalledWith(expect.objectContaining({ domainIds: ["d1", "d2"] }));
    const out = (await byName("create_page").handler({ name: "P", slug: "p", type: "custom" }, ctx)) as { domains: unknown };
    expect(out.domains).toEqual([{ id: "d1", host: "a.example.com", isPrimary: true, isDefault: true }]);
  });

  it("create_page and update_page pass defaultDomainId and describe default-domain uploads", async () => {
    state.pageDashboard.create.mockResolvedValue(pageRow);
    await byName("create_page").handler({ name: "P", slug: "p", type: "custom", domainIds: ["d1"], defaultDomainId: "d1" }, ctx);
    expect(state.pageDashboard.create).toHaveBeenCalledWith(expect.objectContaining({ defaultDomainId: "d1" }));
    state.pageDashboard.get.mockResolvedValue({ id: "p1", editorType: "PUCK" });
    state.pageDashboard.update.mockResolvedValue(pageRow);
    await byName("update_page").handler({ pageId: "p1", defaultDomainId: "d1" }, ctx);
    expect(state.pageDashboard.update).toHaveBeenCalledWith("p1", { defaultDomainId: "d1" });
    expect(byName("create_page").description).toContain("default domain's storage");
    expect(byName("update_page").description).toContain("default domain's storage");
  });

  it("create_page rejects more than 50 domainIds", () => {
    const ids = Array.from({ length: 51 }, (_, i) => `d${i}`);
    const schema = byName("create_page").inputSchema;
    expect(schema.safeParse({ name: "P", slug: "p", type: "custom", domainIds: ids }).success).toBe(false);
    expect(schema.safeParse({ name: "P", slug: "p", type: "custom", domainIds: [] }).success).toBe(true);
  });

  it("update_page passes domainIds, including an empty list", async () => {
    state.pageDashboard.get.mockResolvedValue({ id: "p1", editorType: "PUCK" });
    state.pageDashboard.update.mockResolvedValue(pageRow);
    await byName("update_page").handler({ pageId: "p1", domainIds: [] }, ctx);
    expect(state.pageDashboard.update).toHaveBeenCalledWith("p1", { domainIds: [] });
    const out = (await byName("update_page").handler({ pageId: "p1", name: "N" }, ctx)) as { domains: unknown };
    expect(out.domains).toEqual([{ id: "d1", host: "a.example.com", isPrimary: true, isDefault: true }]);
  });

  it("get_page output includes domains without attachedAt", async () => {
    state.pageDashboard.get.mockResolvedValue(pageRow);
    const out = (await byName("get_page").handler({ pageId: "p1" }, ctx)) as { domains: unknown };
    expect(out.domains).toEqual([{ id: "d1", host: "a.example.com", isPrimary: true, isDefault: true }]);
  });

  it("list_pages forwards domainId and includes domains", async () => {
    state.pageDashboard.list.mockResolvedValue({
      items: [pageRow],
      bindings: [],
      total: 1,
      page: 1,
      perPage: 20,
      totalPages: 1,
    });
    const out = (await byName("list_pages").handler({ domainId: "none" }, ctx)) as {
      pages: Array<{ domains: unknown }>;
    };
    expect(state.pageDashboard.list).toHaveBeenCalledWith(expect.objectContaining({ domainId: "none" }));
    expect(out.pages[0].domains).toEqual([{ id: "d1", host: "a.example.com", isPrimary: true, isDefault: true }]);
  });

  it("descriptions state the domain rules", () => {
    expect(byName("create_page").description).toContain("unique per domain");
    expect(byName("create_page").description).toContain(
      "Fails while the tenant has no domain at all (add one first). Omitted domainIds attaches the fallback default domain (isPrimary), or the earliest domain if there is none.",
    );
    expect(byName("update_page").description).toContain("unique per domain");
    expect(byName("update_page").description).toContain("every domain");
    expect(byName("list_pages").description).toContain("domainId");
  });
});

describe("page currency", () => {
  const withCurrency = (currency: string) => ({ root: { props: { currency } }, content: [], zones: {} });
  const row = { id: "p1", name: "P", slug: "p", type: "checkout", status: "DRAFT", editorType: "PUCK", domains: [] };

  it("rejects a create whose page currency the backend does not sell in", async () => {
    await expect(byName("create_page").handler({ name: "P", slug: "p", type: "checkout", draftData: withCurrency("RON") }, ctx))
      .rejects.toThrow(/Unsupported checkout currency: RON/);
    expect(state.pageDashboard.create).not.toHaveBeenCalled();
  });

  it("accepts the default and backend currencies", async () => {
    state.pageDashboard.create.mockResolvedValue(row);
    for (const c of ["", "USD", "eur"]) {
      await byName("create_page").handler({ name: "P", slug: "p", type: "checkout", draftData: withCurrency(c) }, ctx);
    }
    expect(state.pageDashboard.create).toHaveBeenCalledTimes(3);
  });

  it("rejects an update that switches to an unsold currency but not one that keeps it", async () => {
    state.pageDashboard.get.mockResolvedValue({ ...row, draftData: withCurrency("RON") });
    state.pageDashboard.update.mockResolvedValue(row);
    await byName("update_page").handler({ pageId: "p1", draftData: withCurrency("RON") }, ctx);
    expect(state.pageDashboard.update).toHaveBeenCalledTimes(1);
    state.pageDashboard.get.mockResolvedValue({ ...row, draftData: withCurrency("EUR") });
    await expect(byName("update_page").handler({ pageId: "p1", draftData: withCurrency("PLN") }, ctx))
      .rejects.toThrow(/Unsupported checkout currency: PLN/);
    expect(state.pageDashboard.update).toHaveBeenCalledTimes(1);
  });
});

describe("page scripts", () => {
  const row = { id: "p1", name: "P", slug: "p", type: "checkout", status: "DRAFT", editorType: "PUCK", domains: [] };
  const withContent = (content: string) => ({
    root: { props: {} },
    content: [{ type: "RichTextBlock", props: { id: "rt-1", content } }],
    zones: {},
  });

  it("rejects component content with a script and names the place it belongs", async () => {
    state.pageDashboard.get.mockResolvedValue({ ...row, draftData: withContent(""), settings: {} });
    await expect(byName("update_page").handler({ pageId: "p1", draftData: withContent("<p>x</p><script>alert(1)</script>") }, ctx))
      .rejects.toThrow(/draftData\.content\[0\]\.props\.content contains a script.*headContent or bodyScripts/);
    await expect(byName("create_page").handler({ name: "P", slug: "p", type: "custom", draftData: withContent('<img src="/a.png" onerror="x()">') }, ctx))
      .rejects.toThrow(/contains a script/);
    expect(state.pageDashboard.update).not.toHaveBeenCalled();
    expect(state.pageDashboard.create).not.toHaveBeenCalled();
  });

  it("accepts ordinary rich text", async () => {
    state.pageDashboard.get.mockResolvedValue({ ...row, draftData: withContent(""), settings: {} });
    state.pageDashboard.update.mockResolvedValue(row);
    await byName("update_page").handler({ pageId: "p1", draftData: withContent('<p><a href="https://x.test">x</a></p>') }, ctx);
    expect(state.pageDashboard.update).toHaveBeenCalledTimes(1);
  });

  it("writes headContent and bodyScripts into page settings, keeping other settings", async () => {
    state.pageDashboard.get.mockResolvedValue({ ...row, settings: { cssContent: "body{}", headContent: "<meta name=a>" } });
    state.pageDashboard.update.mockResolvedValue(row);
    await byName("update_page").handler({ pageId: "p1", bodyScripts: "<script>go()</script>" }, ctx);
    expect(state.pageDashboard.update).toHaveBeenCalledWith("p1", {
      settings: { cssContent: "body{}", headContent: "<meta name=a>", bodyScripts: "<script>go()</script>" },
    });
  });

  it("sets scripts on a newly created page and returns them from get_page", async () => {
    state.pageDashboard.create.mockResolvedValue({ ...row, settings: null });
    state.pageDashboard.update.mockResolvedValue(row);
    await byName("create_page").handler({ name: "P", slug: "p", type: "custom", headContent: "<meta name=b>" }, ctx);
    expect(state.pageDashboard.update).toHaveBeenCalledWith("p1", { settings: { headContent: "<meta name=b>" } });

    state.pageDashboard.get.mockResolvedValue({ ...row, settings: { bodyScripts: "<script>1</script>" } });
    const out: any = await byName("get_page").handler({ pageId: "p1" }, ctx);
    expect(out).toMatchObject({ headContent: "", bodyScripts: "<script>1</script>" });
  });
});

describe("create_page with a saved template", () => {
  it("seeds data, settings, meta and planContent from custom: keys", async () => {
    state.pageTemplates.get.mockResolvedValue({
      id: "t1",
      body: { draftData: { root: { props: {} }, content: [] }, settings: { s: 1 }, meta: { m: 1 }, planContent: { p: 1 } },
    });
    state.pageDashboard.create.mockResolvedValue({
      id: "n1", name: "N", slug: "n", type: "CHECKOUT", status: "DRAFT", editorType: "PUCK",
      createdAt: new Date(), updatedAt: new Date(), settings: { s: 1 }, domains: [],
    });
    await byName("create_page").handler({ name: "N", slug: "n", type: "checkout", templateKey: "custom:t1" }, ctx);
    expect(state.pageTemplates.get).toHaveBeenCalledWith("t1");
    const arg = state.pageDashboard.create.mock.calls[0][0];
    expect(arg).toMatchObject({ draftData: { root: { props: {} }, content: [] }, settings: { s: 1 }, meta: { m: 1 }, planContent: { p: 1 } });
    expect(arg.templateName).toBeUndefined();
    expect(getTemplateData).not.toHaveBeenCalled();
  });
});

describe("create_page with a saved template and HTML editor", () => {
  it("is rejected", async () => {
    await expect(
      byName("create_page").handler({ name: "N", slug: "n", type: "checkout", editorType: "HTML", templateKey: "custom:t1" }, ctx),
    ).rejects.toThrow("Saved templates can only create component (Puck) pages");
    expect(state.pageDashboard.create).not.toHaveBeenCalled();
  });
});

describe("page lock in read results", () => {
  it("list_pages and get_page report locked pages", async () => {
    const lockedAt = new Date("2026-12-01T00:00:00Z");
    state.pageDashboard.list.mockResolvedValue({
      items: [
        { id: "p1", name: "A", slug: "a", type: "custom", status: "PUBLISHED", editorType: "PUCK", domains: [], lockedAt },
        { id: "p2", name: "B", slug: "b", type: "custom", status: "PUBLISHED", editorType: "PUCK", domains: [], lockedAt: null },
      ],
      total: 2, page: 1, perPage: 20, totalPages: 1, bindings: [],
    });
    const out: any = await byName("list_pages").handler({}, ctx);
    expect(out.pages[0]).toMatchObject({ locked: true, lockedAt });
    expect(out.pages[1]).toMatchObject({ locked: false, lockedAt: null });

    state.pageDashboard.get.mockResolvedValue({
      id: "p1", name: "A", slug: "a", type: "custom", status: "DRAFT", editorType: "PUCK", templateName: null,
      draftData: null, publishedData: null, htmlContent: null, draftHtml: null, meta: {}, publishedAt: null, domains: [], lockedAt,
    });
    const one: any = await byName("get_page").handler({ pageId: "p1" }, ctx);
    expect(one).toMatchObject({ locked: true, lockedAt });
  });

  it("update_page tells agents not to work around a lock", () => {
    expect(byName("update_page").description).toContain("PAGE_LOCKED");
  });
});

describe("create_page into a funnel", () => {
  const created = { id: "np1", name: "Up", slug: "up", type: "upsell", status: "DRAFT", editorType: "PUCK", domains: [] };
  beforeEach(() => {
    state.perms = new Set(["PAGES", "PAGES_CREATE", "FUNNELS"]);
    state.pageDashboard.create.mockResolvedValue(created);
    state.pageDashboard.listDomains.mockResolvedValue([
      { id: "d1", host: "a.test", isPrimary: true, pageCount: 0 },
      { id: "d2", host: "b.test", isPrimary: false, pageCount: 0 },
    ]);
    state.funnelComposing.checkoutDomainIds.mockResolvedValue(["d1", "d2"]);
    state.funnelComposing.assertCanAddNewPage.mockResolvedValue(undefined);
    state.funnelComposing.addStep.mockResolvedValue(undefined);
  });

  it("requires stepSlug with funnelId and creates nothing without it", async () => {
    await expect(
      byName("create_page").handler({ name: "Up", slug: "up", type: "upsell", funnelId: "f1" }, ctx),
    ).rejects.toThrow(/stepSlug/);
    expect(state.pageDashboard.create).not.toHaveBeenCalled();
  });

  it("requires FUNNELS when funnelId is given", async () => {
    state.perms = new Set(["PAGES", "PAGES_CREATE"]);
    await expect(
      byName("create_page").handler({ name: "Up", slug: "up", type: "upsell", funnelId: "f1", stepSlug: "up" }, ctx),
    ).rejects.toThrow("Forbidden: FUNNELS");
    expect(state.pageDashboard.create).not.toHaveBeenCalled();
  });

  it("creates nothing when the preflight rejects", async () => {
    state.funnelComposing.assertCanAddNewPage.mockRejectedValue(new Error('stepSlug must be unique within funnel: "up"'));
    await expect(
      byName("create_page").handler({ name: "Up", slug: "up", type: "upsell", funnelId: "f1", stepSlug: "up" }, ctx),
    ).rejects.toThrow(/unique/);
    expect(state.pageDashboard.create).not.toHaveBeenCalled();
  });

  it("puts the page on the funnel checkout domains and appends the step", async () => {
    const out: any = await byName("create_page").handler(
      { name: "Up", slug: "up", type: "upsell", funnelId: "f1", stepSlug: "up" },
      ctx,
    );
    expect(state.funnelComposing.assertCanAddNewPage).toHaveBeenCalledWith({
      funnelId: "f1",
      stepSlug: "up",
      page: expect.objectContaining({ name: "Up", type: "upsell", domains: [expect.objectContaining({ id: "d1", host: "a.test" }), expect.objectContaining({ id: "d2", host: "b.test" })] }),
    });
    expect(state.pageDashboard.create).toHaveBeenCalledWith(expect.objectContaining({ domainIds: ["d1", "d2"] }));
    expect(state.funnelComposing.addStep).toHaveBeenCalledWith({ funnelId: "f1", stepSlug: "up", pageId: "np1" });
    expect(out.funnelStep).toEqual({ funnelId: "f1", stepSlug: "up" });
  });

  it("passes explicit domainIds through unchanged", async () => {
    await byName("create_page").handler(
      { name: "Up", slug: "up", type: "upsell", funnelId: "f1", stepSlug: "up", domainIds: ["d2"] },
      ctx,
    );
    expect(state.pageDashboard.create).toHaveBeenCalledWith(expect.objectContaining({ domainIds: ["d2"] }));
    expect(state.funnelComposing.checkoutDomainIds).not.toHaveBeenCalled();
  });

  it("names the new page id and add_funnel_page when appending fails after create", async () => {
    state.funnelComposing.addStep.mockRejectedValue(new Error("boom"));
    await expect(
      byName("create_page").handler({ name: "Up", slug: "up", type: "upsell", funnelId: "f1", stepSlug: "up" }, ctx),
    ).rejects.toThrow(/np1[\s\S]*add_funnel_page/);
  });

  it("reports an unknown funnel as FunnelNotFoundError so REST answers 404", async () => {
    const { FunnelNotFoundError } = await import("@/modules/funnel-dashboard/application/manage-funnels.service");
    state.funnelComposing.checkoutDomainIds.mockRejectedValue(new Error("Funnel not found: f9"));
    await expect(
      byName("create_page").handler({ name: "Up", slug: "up", type: "upsell", funnelId: "f9", stepSlug: "up" }, ctx),
    ).rejects.toBeInstanceOf(FunnelNotFoundError);
    expect(state.pageDashboard.create).not.toHaveBeenCalled();
  });

  it("tells agents that pages outside a funnel are not counted", () => {
    expect(byName("create_page").description).toContain("not counted in funnel analytics");
  });
});


describe("update_page preview", () => {
  const dom = (id: string, host: string, isDefault: boolean) => ({ id, host, isPrimary: false, isDefault, attachedAt: new Date() });
  const page = {
    id: "p1", name: "Old", slug: "old", type: "custom", status: "DRAFT", editorType: "PUCK",
    draftData: null, domains: [dom("d1", "a.example.com", true), dom("d2", "b.example.com", false)],
  };
  const run = (input: Record<string, unknown>) =>
    byName("update_page").preview!({ pageId: "p1", ...input }, ctx as never);

  it("lists changed fields only and marks content as changed", async () => {
    state.pageDashboard.get.mockResolvedValue(page);
    expect(await run({ name: "Old", slug: "new", publish: true, draftData: { content: [] } })).toEqual({
      changes: [
        { field: "slug", before: "old", after: "new" },
        { field: "publish", before: "DRAFT", after: "PUBLISHED" },
        { field: "content", before: null, after: "changed" },
      ],
    });
    expect(state.pageDashboard.update).not.toHaveBeenCalled();
  });

  it("resolves domain ids to hostnames", async () => {
    state.pageDashboard.get.mockResolvedValue(page);
    state.pageDashboard.listDomains.mockResolvedValue([{ id: "d3", host: "c.example.com", isPrimary: false, pageCount: 0 }]);
    expect(await run({ domainIds: ["d2", "d3"], defaultDomainId: "d2" })).toEqual({
      changes: [
        { field: "domainIds", before: "a.example.com, b.example.com", after: "b.example.com, c.example.com" },
        { field: "defaultDomainId", before: "a.example.com", after: "b.example.com" },
      ],
    });
  });

  it("rejects an unknown domain and a missing page", async () => {
    state.pageDashboard.get.mockResolvedValue(page);
    state.pageDashboard.listDomains.mockResolvedValue([]);
    await expect(run({ domainIds: ["nope"] })).rejects.toThrow(McpRequestError);
    const { PageDashboardError } = await import("@/modules/authoring/application/page-dashboard-service");
    state.pageDashboard.get.mockRejectedValue(new PageDashboardError(404, "Page not found"));
    const err = await run({ name: "x" }).catch((e) => e);
    expect(err).toBeInstanceOf(McpRequestError);
    expect(err.message).toBe("Page not found");
  });
});
