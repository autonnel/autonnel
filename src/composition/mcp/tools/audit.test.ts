import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuditEntryView } from "@/lib/audit/types";

const h = vi.hoisted(() => ({ list: vi.fn(), visible: vi.fn(), principal: { userId: "u1" } as { userId: string } | null }));

vi.mock("@/lib/audit/repository", async (orig) => ({
  ...(await orig<typeof import("@/lib/audit/repository")>()),
  makeAuditRepository: () => ({ list: h.list, exportRows: vi.fn() }),
}));
vi.mock("@/lib/policy/visible-funnels", () => ({ resolveVisibleFunnels: (u: { id: string }) => h.visible(u) }));
vi.mock("@/modules/identity/published/principal", () => ({ getPrincipal: () => h.principal }));

import { auditTools } from "./audit";
import { McpRequestError } from "../tool-errors";

const tool = auditTools()[0];
const call = (input: unknown) => tool.handler(tool.inputSchema.parse(input), { locals: {} });

function entry(over: Partial<AuditEntryView> = {}): AuditEntryView {
  return {
    id: "a1",
    seq: "3",
    occurredAt: "2026-12-01T10:00:00.000Z",
    actorKind: "mcp",
    actorUserId: "u2",
    apiKeyId: "k1",
    agentActionId: null,
    actorLabel: "Bot key (Bea)",
    ip: "1.2.3.4",
    userAgent: "curl/8",
    action: "page.deleted",
    entityType: "page",
    entityId: "p1",
    entityLabel: "Landing",
    summary: "Deleted page Landing",
    changes: null,
    context: {
      scoped: true,
      funnelIds: ["fA", "fB"],
      pages: [
        { pageId: "p1", url: "https://shop.test/a", funnelId: "fA", visits3d: 40, adVisits3d: 9 },
        { pageId: "p2", url: "https://shop.test/b", funnelId: "fB", visits3d: 1, adVisits3d: 0 },
      ],
    },
    requestPath: "/api/mcp",
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.principal = { userId: "u1" };
  h.visible.mockResolvedValue({ all: true });
  h.list.mockResolvedValue({ rows: [entry()], nextCursor: "c2" });
});

describe("list_audit_log", () => {
  it("is a read-only SETTINGS_AUDIT tool that respects funnel visibility", () => {
    expect(auditTools().map((t) => [t.name, t.requiredFeature, t.writeAccess, !!t.respectsFunnelVisibility])).toEqual([
      ["list_audit_log", "SETTINGS_AUDIT", false, true],
    ]);
    expect(tool.description).toMatch(/at most 200/i);
  });

  it("passes filters, caps the limit at 200 and returns compact rows", async () => {
    const out: any = await call({ range: "24h", entityType: "page", entityId: "p1", action: "page.", actorKind: "mcp", limit: 1000 });
    const [filter, viewer] = h.list.mock.calls[0];
    expect(filter).toMatchObject({ entityType: "page", entityId: "p1", actionPrefix: "page.", actorKind: "mcp", limit: 200 });
    expect(viewer).toEqual({ visible: { all: true } });
    expect(out.nextCursor).toBe("c2");
    expect(out.range.from).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(out.entries).toEqual([
      {
        id: "a1",
        occurredAt: "2026-12-01T10:00:00.000Z",
        actorKind: "mcp",
        actor: "Bot key (Bea)",
        actorUserId: "u2",
        apiKeyId: "k1",
        agentActionId: null,
        action: "page.deleted",
        entityType: "page",
        entityId: "p1",
        entityLabel: "Landing",
        summary: "Deleted page Landing",
        changes: null,
        pages: [
          { pageId: "p1", url: "https://shop.test/a", funnelId: "fA", sessions3d: 40, adSessions3d: 9 },
          { pageId: "p2", url: "https://shop.test/b", funnelId: "fB", sessions3d: 1, adSessions3d: 0 },
        ],
        ip: "1.2.3.4",
        requestPath: "/api/mcp",
      },
    ]);
  });

  it("only shows pages of funnels the caller can see", async () => {
    h.visible.mockResolvedValue({ all: false, funnelIds: ["fA"] });
    const out: any = await call({});
    expect(h.visible).toHaveBeenCalledWith({ id: "u1" });
    expect(h.list.mock.calls[0][1]).toEqual({ visible: { all: false, funnelIds: ["fA"] } });
    expect(out.entries[0].pages.map((p: any) => p.pageId)).toEqual(["p1"]);
  });

  it("rejects bad input as a request error", async () => {
    expect(() => tool.inputSchema.parse({ actorKind: "robot" })).toThrow();
    await expect(call({ from: "2026-11-03", to: "2026-11-01" })).rejects.toBeInstanceOf(McpRequestError);
  });

  it("needs a caller", async () => {
    h.principal = null;
    await expect(call({})).rejects.toBeInstanceOf(McpRequestError);
  });
});
