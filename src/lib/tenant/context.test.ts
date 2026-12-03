import { describe, it, expect, vi } from "vitest";
import {
  runWithTenant,
  runWithContext,
  runWithActor,
  getAuditActor,
  markSemanticAudit,
  semanticAuditWritten,
  beginRequestAudit,
  getAuditDefer,
  runCollectingAudit,
  getCurrentTenantId,
  tryGetTenantId,
} from "./context";
import { DEFAULT_TENANT } from "../../modules/shared-kernel";

describe("tenant context (ALS)", () => {
  it("exposes the active tenant inside runWithTenant", () => {
    runWithTenant("t_1", () => {
      expect(getCurrentTenantId()).toBe("t_1");
    });
  });

  it("nested runs override and restore", () => {
    runWithTenant("outer", () => {
      runWithTenant("inner", () => expect(getCurrentTenantId()).toBe("inner"));
      expect(getCurrentTenantId()).toBe("outer");
    });
  });

  it("getCurrentTenantId falls back to DEFAULT_TENANT outside any run (OSS single-tenant)", () => {
    expect(getCurrentTenantId()).toBe(DEFAULT_TENANT);
  });

  it("tryGetTenantId returns undefined outside any run", () => {
    expect(tryGetTenantId()).toBeUndefined();
  });

  // Regression: Vite dev HMR re-evaluates this module on edits. The store must survive that, or
  // middleware writes the principal into one ALS instance while page code reads another (empty),
  // silently logging the admin out after every save. Re-evaluating must reuse the same store.
  it("shares one ALS across module re-evaluation (dev HMR cannot split the store)", async () => {
    const first = await import("./context");
    vi.resetModules();
    const second = await import("./context");

    first.runWithTenant("hmr_survivor", () => {
      expect(second.getCurrentTenantId()).toBe("hmr_survivor");
    });
  });
});

describe("audit actor context", () => {
  it("defaults to the system actor outside any run", () => {
    expect(getAuditActor()).toEqual({ kind: "system" });
  });

  it("runWithActor sets the actor without inventing a tenant", () => {
    runWithActor({ kind: "cli" }, () => {
      expect(getAuditActor()).toEqual({ kind: "cli" });
      expect(tryGetTenantId()).toBeUndefined();
    });
  });

  it("runWithActor keeps the tenant and principal of the enclosing run", () => {
    runWithContext({ tenantId: "t_a", principal: null }, () => {
      runWithActor({ kind: "agent", userId: "u1", agentActionId: "a1" }, () => {
        expect(getCurrentTenantId()).toBe("t_a");
        expect(getAuditActor()).toEqual({ kind: "agent", userId: "u1", agentActionId: "a1" });
      });
    });
  });

  it("nested runWithContext and runWithTenant inherit the actor, the defer hook and the request flag", () => {
    const defer = vi.fn();
    runWithTenant("t_outer", () => {
      beginRequestAudit({ actor: { kind: "session", userId: "u1" }, defer });
      runWithContext({ tenantId: "t_inner", principal: null }, () => {
        expect(getAuditActor()).toEqual({ kind: "session", userId: "u1" });
        expect(getAuditDefer()).toBe(defer);
        runWithTenant("t_deeper", () => {
          expect(getAuditActor().kind).toBe("session");
          markSemanticAudit();
        });
      });
      expect(semanticAuditWritten()).toBe(true);
    });
  });

  it("runWithContext can override the inherited actor", () => {
    runWithTenant("t", () => {
      beginRequestAudit({ actor: { kind: "session", userId: "u1" } });
      runWithContext({ tenantId: "t", principal: null, actor: { kind: "mcp", userId: "u1", apiKeyId: "k1" } }, () => {
        expect(getAuditActor()).toEqual({ kind: "mcp", userId: "u1", apiKeyId: "k1" });
      });
      expect(getAuditActor().kind).toBe("session");
    });
  });

  it("the semantic flag is per request and off until marked", () => {
    runWithTenant("t", () => {
      beginRequestAudit({ actor: { kind: "session" } });
      expect(semanticAuditWritten()).toBe(false);
    });
    expect(semanticAuditWritten()).toBe(false);
    expect(() => markSemanticAudit()).not.toThrow();
  });

  it("runCollectingAudit waits for writes deferred inside it, including ones deferred while draining", async () => {
    const order: string[] = [];
    const later = (label: string, then?: () => void) =>
      new Promise<void>((resolve) => setTimeout(() => {
        order.push(label);
        then?.();
        resolve();
      }, 5));
    await runCollectingAudit({ kind: "cron" }, async () => {
      expect(getAuditActor()).toEqual({ kind: "cron" });
      const defer = getAuditDefer()!;
      defer(later("first", () => defer(later("second"))));
    });
    order.push("returned");
    expect(order).toEqual(["first", "second", "returned"]);
  });
});
