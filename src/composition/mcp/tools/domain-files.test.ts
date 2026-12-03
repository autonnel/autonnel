import { describe, it, expect, vi, beforeEach } from "vitest";

// Audit rows are covered by the *.audit tests; here they would only hit the dummy test database.
vi.mock('@/lib/audit/record', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audit/record')>()),
  recordAudit: () => undefined,
}));
vi.mock('@/lib/audit/snapshot', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audit/snapshot')>()),
  auditPagesBefore: async (pageIds: string[]) => ({ pageIds }),
  auditFunnelBefore: async () => ({ name: null, pageIds: [] }),
  auditDomainBefore: async () => ({ host: null, pageIds: [] }),
  recordDomainAudit: async () => undefined,
  recordDomainSettings: async () => undefined,
}));
import { DomainNotFoundError } from "@/modules/site-config/application/manage-domains.service";
import { ManageDomainFilesService } from "@/modules/site-config/application/manage-domain-files.service";
import type { DomainFileRepository } from "@/modules/site-config/application/ports";
import { MAX_FILE_BYTES, type DomainFileMeta } from "@/modules/site-config/domain/domain-file";
import { McpConflictError, McpNotFoundError, McpPayloadTooLargeError, McpRequestError } from "../tool-errors";
import { bytesToBase64 } from "@/lib/utils/base64";

type Row = DomainFileMeta & { content: Uint8Array };

const state = vi.hoisted(() => ({ files: null as unknown, rows: [] as Row[] }));

vi.mock("@/composition/make-site-config", () => ({
  makeSiteConfig: () => ({
    domains: { list: async () => [{ id: "d1", host: "shop.com", isPrimary: true }] },
    files: state.files,
  }),
}));

import { domainFileTools } from "./domain-files";

function repo(): DomainFileRepository {
  const meta = ({ content: _c, ...m }: Row): DomainFileMeta => m;
  let seq = 0;
  return {
    list: async (d) => state.rows.filter((r) => r.domainId === d).map(meta),
    findById: async (id) => { const r = state.rows.find((x) => x.id === id); return r ? meta(r) : null; },
    findByPath: async (d, p) => { const r = state.rows.find((x) => x.domainId === d && x.path === p); return r ? meta(r) : null; },
    readContent: async (d, p) => { const r = state.rows.find((x) => x.domainId === d && x.path === p); return r ? { meta: meta(r), content: r.content } : null; },
    create: async (d, input) => { const r = { id: `f${++seq}`, domainId: d, createdAt: new Date(), updatedAt: new Date(), ...input }; state.rows.push(r); return meta(r); },
    update: async (id, patch) => { const r = state.rows.find((x) => x.id === id)!; Object.assign(r, patch); return meta(r); },
    delete: async (id) => { state.rows.splice(state.rows.findIndex((x) => x.id === id), 1); },
    usage: async (d) => { const own = state.rows.filter((r) => r.domainId === d); return { count: own.length, bytes: own.reduce((n, r) => n + r.size, 0) }; },
  };
}

const tool = (name: string) => domainFileTools().find((t) => t.name === name)!;
const run = (name: string, input: Record<string, unknown>) => tool(name).handler(tool(name).inputSchema.parse(input) as never, { locals: {} } as never) as Promise<any>;
const all = Uint8Array.from({ length: 256 }, (_, i) => i);

beforeEach(() => {
  state.rows = [];
  state.files = new ManageDomainFilesService(repo(), () => ({ prefixes: ["/api/"], paths: [], builtin: new Set() }), async () => {});
});

describe("domain file tools", () => {
  it("declares feature, write access and limits in descriptions", () => {
    for (const t of domainFileTools()) expect(t.requiredFeature).toBe("SETTINGS_DOMAINS");
    expect(tool("list_domain_files").writeAccess).toBe(false);
    expect(tool("get_domain_file").writeAccess).toBe(false);
    expect(tool("put_domain_file").writeAccess).toBe(true);
    expect(tool("delete_domain_file").writeAccess).toBe(true);
    expect(tool("put_domain_file").description).toMatch(/10 MB/);
    expect(tool("put_domain_file").description).toMatch(/robots\.txt/);
  });

  it("round-trips utf8 text and normalizes the leading slash", async () => {
    await run("put_domain_file", { domain: "shop.com", path: "sitemap.xml", content: "<urlset/>", encoding: "utf8" });
    expect(state.rows[0]!.path).toBe("/sitemap.xml");
    const file = await run("get_domain_file", { domain: "shop.com", path: "sitemap.xml" });
    expect(file).toMatchObject({ path: "/sitemap.xml", content: "<urlset/>", encoding: "utf8", contentType: "application/xml; charset=utf-8" });
    const forced = await run("get_domain_file", { domain: "shop.com", path: "/sitemap.xml", encoding: "base64" });
    expect(forced.content).toBe(bytesToBase64(new TextEncoder().encode("<urlset/>")));
  });

  it("round-trips binary as base64", async () => {
    await run("put_domain_file", { domain: "shop.com", path: "/x.png", content: bytesToBase64(all), encoding: "base64" });
    const file = await run("get_domain_file", { domain: "d1", path: "/x.png" });
    expect(file.encoding).toBe("base64");
    expect(file.content).toBe(bytesToBase64(all));
  });

  it("lists with usage and limits", async () => {
    await run("put_domain_file", { domain: "shop.com", path: "/a.txt", content: "abc", encoding: "utf8" });
    const list = await run("list_domain_files", { domain: "shop.com" });
    expect(list.files.map((f: { path: string }) => f.path)).toEqual(["/a.txt"]);
    expect(list.usage).toEqual({ count: 1, bytes: 3 });
    expect(list.limits.maxFileBytes).toBe(MAX_FILE_BYTES);
  });

  it("maps errors to MCP error classes", async () => {
    await expect(run("put_domain_file", { domain: "shop.com", path: "/a.bin", content: "!!", encoding: "base64" })).rejects.toBeInstanceOf(McpRequestError);
    await expect(run("put_domain_file", { domain: "shop.com", path: "/api/a.json", content: "{}", encoding: "utf8" })).rejects.toBeInstanceOf(McpRequestError);
    const big = bytesToBase64(new Uint8Array(MAX_FILE_BYTES + 1));
    await expect(run("put_domain_file", { domain: "shop.com", path: "/big.bin", content: big, encoding: "base64" })).rejects.toBeInstanceOf(McpPayloadTooLargeError);
    await expect(run("list_domain_files", { domain: "nope.com" })).rejects.toBeInstanceOf(DomainNotFoundError);
    await expect(run("delete_domain_file", { domain: "shop.com", path: "/missing.txt" })).rejects.toBeInstanceOf(McpNotFoundError);
    await expect(run("get_domain_file", { domain: "shop.com", path: "/missing.txt" })).rejects.toBeInstanceOf(McpNotFoundError);
    expect(McpConflictError).toBeTruthy();
  });

  it("deletes by path", async () => {
    await run("put_domain_file", { domain: "shop.com", path: "/a.txt", content: "abc", encoding: "utf8" });
    expect(await run("delete_domain_file", { domain: "shop.com", path: "a.txt" })).toEqual({ deleted: true });
    expect(state.rows).toHaveLength(0);
  });
});
