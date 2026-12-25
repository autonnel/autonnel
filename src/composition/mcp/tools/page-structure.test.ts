import { beforeEach, describe, expect, it, vi } from "vitest";
import { McpNotFoundError, McpRequestError } from "../tool-errors";

interface PageRow {
  id: string;
  name: string;
  slug: string;
  type: string;
  status: string;
  editorType: string;
  publishedData: unknown;
  htmlContent: string | null;
  hosts: string[];
  updatedAt?: Date;
}

const h = vi.hoisted(() => ({
  visible: { all: true, funnelIds: [] as string[] } as { all: boolean; funnelIds?: string[] },
  pages: [] as PageRow[],
  funnels: [] as Array<{ id: string; steps: Array<{ stepSlug: string; pageId: string }>; urlPath?: string; urlDomain?: { id: string; host: string } }>,
  sessions: new Map<string, { visits: number; adVisits: number; lastVisitAt: Date | null }>(),
  sessionCalls: [] as Array<{ tenantId: string; ids?: string[]; days?: number; since?: Date }>,
  byHost: null as null | ((host: string, slug: string) => unknown),
}));

const pageMatches = (p: PageRow, where: any): boolean => {
  if (where?.OR && !where.OR.some((w: any) => pageMatches(p, w))) return false;
  if (where?.id !== undefined) {
    if (typeof where.id === "string" && p.id !== where.id) return false;
    if (where.id?.in && !where.id.in.includes(p.id)) return false;
  }
  if (where?.status && p.status !== where.status) return false;
  if (where?.domains?.some) {
    const host = where.domains.some.domain?.host;
    if (p.hosts.length === 0 || (host && !p.hosts.includes(host))) return false;
  }
  return true;
};

const db = {
  page: {
    findMany: vi.fn(async ({ where }: any) => h.pages.filter((p) => pageMatches(p, where))),
    findFirst: vi.fn(async ({ where }: any) => h.pages.find((p) => pageMatches(p, where)) ?? null),
  },
  funnel: { findMany: vi.fn(async () => h.funnels) },
  domain: { findMany: vi.fn(async () => [...new Set(h.pages.flatMap((p) => p.hosts))].map((host) => ({ host }))) },
};

vi.mock("@/modules/platform/infra/prisma-tenant-extension", () => ({ getTenantPrisma: () => db }));
vi.mock("@/modules/identity/published/principal", () => ({ getPrincipal: () => ({ userId: "u1" }) }));
vi.mock("@/lib/policy/visible-funnels", () => ({ resolveVisibleFunnels: async () => h.visible }));
vi.mock("@/lib/tenant/context", async (orig) => ({ ...(await orig<typeof import("@/lib/tenant/context")>()), getCurrentTenantId: () => "t1" }));
vi.mock("@/lib/pages/page-sessions", () => ({
  countPageSessions: async (tenantId: string, ids: string[], since: Date) => {
    h.sessionCalls.push({ tenantId, ids, since });
    return new Map(ids.filter((id) => h.sessions.has(id)).map((id) => [id, h.sessions.get(id)!]));
  },
  tenantPageSessions: async (tenantId: string, days: number) => {
    h.sessionCalls.push({ tenantId, days });
    return new Map(h.sessions);
  },
}));
vi.mock("@/lib/storefront/sibling-hosts", () => ({
  loadPageHosts: async (ids: string[]) => new Map(ids.map((id) => [id, h.pages.find((p) => p.id === id)?.hosts ?? []])),
  loadPageEntryUrls: async (ids: string[], preferred?: string) => {
    const out = new Map<string, string>();
    for (const id of ids) {
      const p = h.pages.find((x) => x.id === id);
      if (!p || p.hosts.length === 0) continue;
      const host = preferred && p.hosts.includes(preferred) ? preferred : p.hosts[0];
      out.set(id, `https://${host}/${p.slug}`);
    }
    return out;
  },
}));
vi.mock("@/lib/storefront/funnel-url-lookup", () => ({
  findFunnelEntryByUrl: async (host: string, slug: string) => {
    const f = h.funnels.find((x) => x.urlDomain?.host === host && x.urlPath === slug);
    return f ? { funnelId: f.id, pageId: f.steps[0].pageId } : null;
  },
}));
vi.mock("@/lib/storefront/find-page-by-host", () => ({
  findPublishedPageByHost: async (host: string, slug: string) =>
    h.byHost ? h.byHost(host, slug) : h.pages.find((p) => p.status === "PUBLISHED" && p.hosts.includes(host) && p.slug === slug) ?? null,
}));

import { clearLiveLinksCache, LIVE_LINKS_BATCH, liveCoveragePages, pageStructureTools } from "./page-structure";

const tool = (name: string) => pageStructureTools().find((t) => t.name === name)!;
const call = (name: string, input: unknown) => tool(name).handler(tool(name).inputSchema.parse(input), { locals: {} }) as Promise<any>;

const page = (over: Partial<PageRow> & { id: string }): PageRow => ({
  name: over.id.toUpperCase(),
  slug: over.id,
  type: "CUSTOM",
  status: "PUBLISHED",
  editorType: "PUCK",
  publishedData: null,
  htmlContent: null,
  hosts: ["shop.example"],
  ...over,
});

const at = (iso: string) => new Date(iso);

beforeEach(() => {
  vi.clearAllMocks();
  clearLiveLinksCache();
  h.visible = { all: true, funnelIds: [] };
  h.byHost = null;
  h.sessionCalls.length = 0;
  h.pages = [
    page({ id: "lp1" }),
    page({ id: "co1", type: "CHECKOUT", hosts: ["pay.example"] }),
    page({ id: "lp2", hosts: ["other.example"] }),
    page({ id: "lp3" }),
    page({ id: "draft", status: "DRAFT" }),
    page({ id: "nodomain", hosts: [] }),
  ];
  h.funnels = [
    { id: "f1", steps: [{ stepSlug: "co", pageId: "co1" }, { stepSlug: "lp", pageId: "lp1" }] },
    { id: "f2", steps: [{ stepSlug: "lp", pageId: "lp2" }] },
  ];
  h.sessions = new Map([
    ["lp1", { visits: 10, adVisits: 4, lastVisitAt: at("2026-12-02T10:00:00Z") }],
    ["co1", { visits: 3, adVisits: 0, lastVisitAt: at("2026-12-02T12:00:00Z") }],
    ["lp2", { visits: 50, adVisits: 20, lastVisitAt: at("2026-12-01T09:00:00Z") }],
    ["lp3", { visits: 0, adVisits: 0, lastVisitAt: null }],
  ]);
});

describe("page structure tool definitions", () => {
  it("are read-only PAGES tools that respect funnel visibility", () => {
    expect(pageStructureTools().map((t) => [t.name, t.requiredFeature, t.writeAccess, !!t.respectsFunnelVisibility])).toEqual([
      ["list_live_pages", "PAGES", false, true],
      ["list_live_links", "PAGES", false, true],
      ["get_page_links", "PAGES", false, true],
    ]);
  });

  it("say that runtime links are not visible", () => {
    expect(tool("get_page_links").description).toMatch(/runtime/i);
  });
});

describe("list_live_pages", () => {
  it("lists published pages on a domain with sessions in the window, newest traffic first", async () => {
    const out = await call("list_live_pages", {});
    expect(out.pages.map((p: any) => p.pageId)).toEqual(["co1", "lp1", "lp2"]);
    const lp1 = out.pages.find((p: any) => p.pageId === "lp1");
    expect(lp1).toEqual({
      pageId: "lp1",
      name: "LP1",
      url: "https://shop.example/lp1",
      host: "shop.example",
      slug: "lp1",
      funnelUrl: null,
      funnelId: "f1",
      stepSlug: "lp",
      nextStepUrl: "https://pay.example/co1",
      visits: 10,
      adVisits: 4,
      lastVisitAt: "2026-12-02T10:00:00.000Z",
    });
    expect(out.pages.find((p: any) => p.pageId === "co1").nextStepUrl).toBeNull();
    expect(out.truncated).toBe(false);
    expect(h.sessionCalls).toEqual([{ tenantId: "t1", days: 3 }]);
  });

  it("uses the window in days", async () => {
    await call("list_live_pages", { days: 7 });
    expect(h.sessionCalls).toEqual([{ tenantId: "t1", days: 7 }]);
  });

  it("counts sessions with one tenant-wide read however many pages are live", async () => {
    h.pages = Array.from({ length: 1200 }, (_, i) => page({ id: `p${String(i).padStart(4, "0")}` }));
    h.funnels = [];
    h.sessions = new Map(h.pages.map((p) => [p.id, { visits: 2, adVisits: 0, lastVisitAt: at("2026-12-02T10:00:00Z") }]));
    expect((await call("list_live_pages", { limit: 500 })).count).toBe(500);
    expect(h.sessionCalls).toHaveLength(1);
    await call("list_live_links", { limit: 500 });
    expect(h.sessionCalls).toHaveLength(2);
  });

  it("minVisits 0 includes live pages without traffic, last", async () => {
    const out = await call("list_live_pages", { minVisits: 0 });
    expect(out.pages.map((p: any) => p.pageId)).toEqual(["co1", "lp1", "lp2", "lp3"]);
    expect(out.pages[3]).toMatchObject({ pageId: "lp3", funnelId: null, stepSlug: null, nextStepUrl: null, visits: 0, lastVisitAt: null });
  });

  it("adOnly counts ad-click sessions against minVisits", async () => {
    const out = await call("list_live_pages", { adOnly: true, minVisits: 5 });
    expect(out.pages.map((p: any) => p.pageId)).toEqual(["lp2"]);
  });

  it("narrows to a host and a funnel", async () => {
    expect((await call("list_live_pages", { host: "SHOP.example" })).pages.map((p: any) => p.pageId)).toEqual(["lp1"]);
    expect((await call("list_live_pages", { funnelId: "f2" })).pages.map((p: any) => p.pageId)).toEqual(["lp2"]);
  });

  it("only includes pages in funnels the caller can see", async () => {
    h.visible = { all: false, funnelIds: ["f2"] };
    const out = await call("list_live_pages", { minVisits: 0 });
    expect(out.pages.map((p: any) => p.pageId)).toEqual(["lp2"]);
  });

  it("rejects a funnel the caller cannot see, and an unknown funnel, with the same message", async () => {
    h.visible = { all: false, funnelIds: ["f2"] };
    await expect(call("list_live_pages", { funnelId: "f1" })).rejects.toThrow(/not found or not visible/);
    h.visible = { all: true };
    await expect(call("list_live_pages", { funnelId: "nope" })).rejects.toThrow(/not found or not visible/);
  });

  it("caps at limit and flags truncation", async () => {
    const out = await call("list_live_pages", { limit: 2 });
    expect(out.pages.map((p: any) => p.pageId)).toEqual(["co1", "lp1"]);
    expect(out.truncated).toBe(true);
  });

  it("validates bounds", () => {
    expect(() => tool("list_live_pages").inputSchema.parse({ days: 31 })).toThrow();
    expect(() => tool("list_live_pages").inputSchema.parse({ limit: 501 })).toThrow();
  });
});

describe("liveCoveragePages", () => {
  it("lists every live page in system scope with all its funnels and hosts, newest traffic first", async () => {
    h.visible = { all: false, funnelIds: [] };
    h.funnels.push({ id: "f3", steps: [{ stepSlug: "lp", pageId: "lp1" }] });
    h.pages.find((p) => p.id === "lp1")!.hosts = ["shop.example", "alt.example"];
    const out = await liveCoveragePages({ days: 3, minVisits: 1 });
    expect(out).toEqual([
      { pageId: "co1", name: "CO1", funnelIds: ["f1"], hosts: ["pay.example"] },
      { pageId: "lp1", name: "LP1", funnelIds: ["f1", "f3"], hosts: ["shop.example", "alt.example"] },
      { pageId: "lp2", name: "LP2", funnelIds: ["f2"], hosts: ["other.example"] },
    ]);
    expect(h.sessionCalls).toEqual([{ tenantId: "t1", days: 3 }]);
  });

  it("includes live pages that are in no funnel", async () => {
    h.sessions.set("lp3", { visits: 1, adVisits: 0, lastVisitAt: at("2026-12-01T01:00:00Z") });
    const out = await liveCoveragePages({ days: 3, minVisits: 1 });
    expect(out.find((p) => p.pageId === "lp3")).toEqual({ pageId: "lp3", name: "LP3", funnelIds: [], hosts: ["shop.example"] });
  });
});

describe("get_page_links", () => {
  beforeEach(() => {
    h.pages[0].publishedData = {
      root: { props: {} },
      content: [
        { type: "Button", props: { id: "b1", href: "/terms" } },
        { type: "Button", props: { id: "b2", href: "https://partner.example/x" } },
      ],
    };
  });

  it("returns the next step and the published document links of a page by id", async () => {
    const out = await call("get_page_links", { pageId: "lp1" });
    expect(out).toMatchObject({ pageId: "lp1", name: "LP1", url: "https://shop.example/lp1", published: true, truncated: false });
    expect(out.links).toEqual([
      { url: "https://pay.example/co1", kind: "next_step", source: "funnel:f1" },
      { url: "https://shop.example/terms", kind: "internal", source: "Button.href" },
      { url: "https://partner.example/x", kind: "external", source: "Button.href" },
    ]);
  });

  it("finds the page by its URL and resolves against that URL", async () => {
    const out = await call("get_page_links", { url: "https://shop.example/lp1?fbclid=1" });
    expect(out.pageId).toBe("lp1");
    expect(out.url).toBe("https://shop.example/lp1");
    expect(out.links.map((l: any) => l.url)).toContain("https://shop.example/terms");
  });

  it("parses htmlContent of HTML pages", async () => {
    h.pages.push(page({ id: "html1", editorType: "HTML", htmlContent: '<a href="/a">a</a><form action="https://crm.example/f"></form>' }));
    const out = await call("get_page_links", { pageId: "html1" });
    expect(out.links).toEqual([
      { url: "https://shop.example/a", kind: "internal", source: "html:a" },
      { url: "https://crm.example/f", kind: "external", source: "html:form" },
    ]);
  });

  it("reports an unpublished page without links", async () => {
    const out = await call("get_page_links", { pageId: "draft" });
    expect(out).toMatchObject({ pageId: "draft", published: false, links: [] });
  });

  it("requires exactly one of pageId and url", async () => {
    await expect(call("get_page_links", {})).rejects.toThrow(McpRequestError);
    await expect(call("get_page_links", { pageId: "lp1", url: "https://shop.example/lp1" })).rejects.toThrow(McpRequestError);
    await expect(call("get_page_links", { url: "not a url" })).rejects.toThrow(McpRequestError);
  });

  it("not found for unknown pages and URLs", async () => {
    await expect(call("get_page_links", { pageId: "nope" })).rejects.toThrow(McpNotFoundError);
    await expect(call("get_page_links", { url: "https://shop.example/missing" })).rejects.toThrow(McpNotFoundError);
  });

  it("hides pages outside the caller's funnels and only shows next steps of visible funnels", async () => {
    h.visible = { all: false, funnelIds: ["f2"] };
    await expect(call("get_page_links", { pageId: "lp1" })).rejects.toThrow(/not found or not visible/);
    await expect(call("get_page_links", { pageId: "lp3" })).rejects.toThrow(/not found or not visible/);
    await expect(call("get_page_links", { pageId: "nope" })).rejects.toThrow(/not found or not visible/);
    const out = await call("get_page_links", { pageId: "lp2" });
    expect(out.links).toEqual([]);
  });
});

describe("list_live_links", () => {
  beforeEach(() => {
    h.pages[0].publishedData = {
      root: { props: {} },
      content: [
        { type: "Button", props: { id: "b1", href: "/gone" } },
        { type: "Button", props: { id: "b2", href: "https://partner.example/x" } },
      ],
    };
    h.pages[2].publishedData = { root: { props: {} }, content: [{ type: "Button", props: { id: "c1", href: "/gone" } }] };
  });

  it("flattens the next-step and internal links of every live page, one item per page and url", async () => {
    const out = await call("list_live_links", {});
    expect(out.links).toEqual([
      { key: "lp1|https://pay.example/co1", pageId: "lp1", pageName: "LP1", pageUrl: "https://shop.example/lp1", url: "https://pay.example/co1", kind: "next_step", source: "funnel:f1" },
      { key: "lp1|https://shop.example/gone", pageId: "lp1", pageName: "LP1", pageUrl: "https://shop.example/lp1", url: "https://shop.example/gone", kind: "internal", source: "Button.href" },
      { key: "lp2|https://other.example/gone", pageId: "lp2", pageName: "LP2", pageUrl: "https://other.example/lp2", url: "https://other.example/gone", kind: "internal", source: "Button.href" },
    ]);
    expect(out).toMatchObject({ pages: 3, count: 3, truncated: false });
  });

  it("filters by kinds and caps at limit", async () => {
    const ext = await call("list_live_links", { kinds: ["external"] });
    expect(ext.links.map((l: any) => l.url)).toEqual(["https://partner.example/x"]);
    const capped = await call("list_live_links", { limit: 1 });
    expect(capped).toMatchObject({ count: 1, truncated: true });
    expect(() => tool("list_live_links").inputSchema.parse({ kinds: ["mailto"] })).toThrow();
    expect(() => tool("list_live_links").inputSchema.parse({ limit: 501 })).toThrow();
  });

  it("only includes pages in funnels the caller can see", async () => {
    h.visible = { all: false, funnelIds: ["f2"] };
    const out = await call("list_live_links", {});
    expect([...new Set(out.links.map((l: any) => l.pageId))]).toEqual(["lp2"]);
  });

  const docLoads = () => db.page.findMany.mock.calls.filter(([arg]: any) => arg?.select?.publishedData).map(([arg]: any) => arg.where.id.in as string[]);

  it("reads pages in batches and stops once the limit is reached", async () => {
    h.pages = Array.from({ length: 120 }, (_, i) => page({ id: `p${String(i).padStart(3, "0")}`, publishedData: { root: { props: {} }, content: [{ type: "Button", props: { id: "b", href: `/to-${i}` } }] } }));
    h.funnels = [];
    h.sessions = new Map(h.pages.map((p, i) => [p.id, { visits: 5, adVisits: 0, lastVisitAt: at(`2026-12-02T10:${String(i % 60).padStart(2, "0")}:00Z`) }]));
    const out = await call("list_live_links", { limit: 60 });
    expect(out).toMatchObject({ count: 60, truncated: true, pages: 120 });
    const loads = docLoads();
    expect(loads.map((ids) => ids.length)).toEqual([LIVE_LINKS_BATCH, LIVE_LINKS_BATCH]);
    const all = await call("list_live_links", { limit: 500 });
    expect(all).toMatchObject({ count: 120, truncated: false });
  });

  it("reuses the links of an unchanged page and re-reads a page whose version changed", async () => {
    for (const p of h.pages) p.updatedAt = at("2026-12-01T00:00:00Z");
    await call("list_live_links", {});
    expect(docLoads()).toHaveLength(1);
    db.page.findMany.mockClear();
    const again = await call("list_live_links", {});
    expect(docLoads()).toHaveLength(0);
    expect(again.links.map((l: any) => l.url)).toContain("https://shop.example/gone");
    h.pages[0].updatedAt = at("2026-12-02T00:00:00Z");
    h.pages[0].publishedData = { root: { props: {} }, content: [{ type: "Button", props: { id: "b1", href: "/new" } }] };
    db.page.findMany.mockClear();
    const changed = await call("list_live_links", {});
    expect(docLoads()).toEqual([["lp1"]]);
    expect(changed.links.filter((l: any) => l.pageId === "lp1").map((l: any) => l.url)).toEqual(["https://pay.example/co1", "https://shop.example/new"]);
  });
});

describe("funnel URLs", () => {
  beforeEach(() => {
    h.pages = [page({ id: "nodomain", hosts: [], publishedData: { content: [{ type: "Button", props: { href: "/next" } }] } }), page({ id: "lp1" })];
    h.funnels = [
      { id: "f1", steps: [{ stepSlug: "a", pageId: "nodomain" }], urlPath: "sale", urlDomain: { id: "d1", host: "shop.example" } },
      { id: "f2", steps: [{ stepSlug: "b", pageId: "lp1" }], urlPath: "two", urlDomain: { id: "d2", host: "two.example" } },
    ];
    h.sessions = new Map(["nodomain", "lp1"].map((id) => [id, { visits: 5, adVisits: 0, lastVisitAt: null }]));
  });

  it("lists a page that is only reachable through its funnel's URL", async () => {
    const { pages } = await call("list_live_pages", {});
    const byId = new Map(pages.map((p: any) => [p.pageId, p]));
    expect(byId.get("nodomain")).toMatchObject({ url: "https://shop.example/sale", host: "shop.example", funnelUrl: "https://shop.example/sale" });
    expect(byId.get("lp1")).toMatchObject({ url: "https://shop.example/lp1", funnelUrl: "https://two.example/two" });
  });

  it("lists only the next step of the funnel whose URL was given", async () => {
    h.pages.push(page({ id: "co1", type: "CHECKOUT" }), page({ id: "co2", type: "CHECKOUT" }));
    h.funnels = [
      { id: "f1", steps: [{ stepSlug: "a", pageId: "lp1" }, { stepSlug: "c", pageId: "co1" }] },
      { id: "f2", steps: [{ stepSlug: "a", pageId: "lp1" }, { stepSlug: "c", pageId: "co2" }], urlPath: "two", urlDomain: { id: "d1", host: "shop.example" } },
    ];
    const { links } = await call("get_page_links", { url: "https://shop.example/two" });
    expect(links.map((l: any) => l.source)).toEqual(["funnel:f2"]);
    h.visible = { all: false, funnelIds: ["f1"] };
    await expect(call("get_page_links", { url: "https://shop.example/two" })).rejects.toThrow(/not found or not visible/);
  });

  it("filters by host on the funnel URL too", async () => {
    const { pages } = await call("list_live_pages", { host: "two.example" });
    expect(pages).toEqual([expect.objectContaining({ pageId: "lp1", url: "https://two.example/two", host: "two.example" })]);
  });

  it("hides the URL of a funnel the caller cannot see", async () => {
    h.visible = { all: false, funnelIds: ["f2"] };
    expect((await call("list_live_pages", {})).pages.map((p: any) => p.pageId)).toEqual(["lp1"]);
  });

  it("counts the funnel URL host as covered", async () => {
    const rows = await liveCoveragePages({ days: 1, minVisits: 1 });
    expect(rows.find((r) => r.pageId === "nodomain")!.hosts).toEqual(["shop.example"]);
  });

  it("reads page links by funnel URL", async () => {
    const out = await call("get_page_links", { url: "https://shop.example/sale?x=1" });
    expect(out).toMatchObject({ pageId: "nodomain", url: "https://shop.example/sale" });
    expect(out.links[0].url).toBe("https://shop.example/next");
    expect((await call("get_page_links", { pageId: "nodomain" })).url).toBe("https://shop.example/sale");
  });
});
