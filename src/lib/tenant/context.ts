// node:async_hooks is provided on workerd (nodejs_compat).
// getCurrentTenantId() falls back to DEFAULT_TENANT so OSS single-tenant code never threads tenantId;
// tryGetTenantId() returns undefined when no context is established (used by the Prisma extension to
// skip injection for pre-ALS webhook lookups / UserAccount bypass).
import { AsyncLocalStorage } from "node:async_hooks";
import { DEFAULT_TENANT } from "../../modules/shared-kernel";
import type { Principal } from "../../modules/shared-kernel/principal";
import type { AuditActor } from "../audit/types";

type Defer = (task: Promise<unknown>) => void;

// tenantId is absent only under runWithActor with no enclosing run (CLI), which must not scope
// queries to a tenant. actor, audit and defer are inherited by nested runs of the same request.
// One per request. actor and tenantId are the effective ones when a nested run (API key, confirmed
// agent action) acts for someone else, so the request fallback entry names who really made the change.
interface RequestAudit {
  semanticWritten: boolean;
  actor?: AuditActor;
  tenantId?: string;
}

interface TenantStore {
  tenantId?: string;
  principal?: Principal | null;
  actor?: AuditActor;
  audit?: RequestAudit;
  defer?: Defer;
}

// Pin the store to globalThis: Vite's dev HMR re-evaluates this module on edits, and a fresh
// AsyncLocalStorage would let middleware write the principal into one instance while page code
// reads another (null) — silently logging the admin out after every save. No-op in prod/Workers.
type GlobalWithStore = typeof globalThis & { __autonnelTenantAls?: AsyncLocalStorage<TenantStore> };
const als = ((globalThis as GlobalWithStore).__autonnelTenantAls ??= new AsyncLocalStorage<TenantStore>());

function inherited(): Pick<TenantStore, "actor" | "audit" | "defer"> {
  const parent = als.getStore();
  return parent ? { actor: parent.actor, audit: parent.audit, defer: parent.defer } : {};
}

export function runWithTenant<T>(tenantId: string, fn: () => T): T {
  return als.run({ ...inherited(), tenantId }, fn);
}

export function runWithContext<T>(
  store: { tenantId: string; principal?: Principal | null; actor?: AuditActor },
  fn: () => T,
): T {
  const base = inherited();
  if (store.actor && base.audit) {
    base.audit.actor = store.actor;
    base.audit.tenantId = store.tenantId;
  }
  return als.run(
    { ...base, tenantId: store.tenantId, principal: store.principal ?? null, actor: store.actor ?? base.actor },
    fn,
  );
}

export function runWithActor<T>(actor: AuditActor, fn: () => T): T {
  const store = als.getStore();
  if (store?.audit) store.audit.actor = actor;
  return als.run({ ...(store ?? {}), actor }, fn);
}

// For runs with no request waitUntil (scheduled ticks, CLI): audit writes deferred inside fn are
// awaited before it resolves, so the runtime cannot cancel them when the run ends.
export async function runCollectingAudit<T>(actor: AuditActor, fn: () => Promise<T>): Promise<T> {
  const tasks: Promise<unknown>[] = [];
  const defer: Defer = (task) => {
    tasks.push(task.catch(() => {}));
  };
  try {
    return await als.run({ ...(als.getStore() ?? {}), actor, defer }, fn);
  } finally {
    for (let drained = 0; drained < tasks.length; ) {
      const batch = tasks.slice(drained);
      drained = tasks.length;
      await Promise.all(batch);
    }
  }
}

// Called once per request on the store the request runs in, so nested runs share the flag.
export function beginRequestAudit(input: { actor: AuditActor; defer?: Defer }): void {
  const store = als.getStore();
  if (!store) return;
  store.actor = input.actor;
  store.audit = { semanticWritten: false };
  store.defer = input.defer;
}

export function getAuditActor(): AuditActor {
  return als.getStore()?.actor ?? { kind: "system" };
}

export function getAuditDefer(): Defer | undefined {
  return als.getStore()?.defer;
}

export function markSemanticAudit(): void {
  const audit = als.getStore()?.audit;
  if (audit) audit.semanticWritten = true;
}

export function semanticAuditWritten(): boolean {
  return als.getStore()?.audit?.semanticWritten ?? false;
}

// One tool call in its own audit flag, so each call of an MCP batch knows whether it wrote a
// semantic entry. A semantic entry still marks the request, which keeps the middleware quiet.
export async function runToolCallAudit<T>(fn: () => Promise<T>): Promise<{ result: T; semanticWritten: boolean }> {
  const store = als.getStore();
  const parent = store?.audit;
  const audit: RequestAudit = { semanticWritten: false, actor: parent?.actor, tenantId: parent?.tenantId };
  try {
    const result = await als.run({ ...(store ?? {}), audit }, fn);
    return { result, semanticWritten: audit.semanticWritten };
  } finally {
    if (audit.semanticWritten && parent) parent.semanticWritten = true;
  }
}

export function requestAuditState(): Readonly<RequestAudit> & { actor: AuditActor; tenantId: string } | undefined {
  const store = als.getStore();
  if (!store?.audit) return undefined;
  return {
    ...store.audit,
    actor: store.audit.actor ?? store.actor ?? { kind: "system" },
    tenantId: store.audit.tenantId ?? store.tenantId ?? DEFAULT_TENANT,
  };
}

export function getCurrentTenantId(): string {
  return als.getStore()?.tenantId ?? DEFAULT_TENANT;
}

export function tryGetTenantId(): string | undefined {
  return als.getStore()?.tenantId;
}

export function getCurrentPrincipal(): Principal | null {
  return als.getStore()?.principal ?? null;
}
