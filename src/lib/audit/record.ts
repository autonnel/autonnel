import { FUNNEL_URL_SELECT, type FunnelUrlRow } from '@/lib/funnels/funnel-url';
import { withFollowedDomains } from '@/lib/funnels/followed-url';
import { funnelUrlsByPage } from '@/lib/funnels/funnel-url-pages';
import { createHash } from 'node:crypto';
import { disposeRequestDb, getBasePrisma, getRequestDb, runWithRequestDb } from '@/lib/db';
import { createLogger } from '@/lib/logger';
import { countPageSessions } from '@/lib/pages/page-sessions';
import { stepPageIds } from '@/lib/dashboard/domain-filter';
import { isHookUrlKey, isSecretKey } from '@/lib/security/secret-key';
import { loadPageEntryUrls } from '@/lib/storefront/sibling-hosts';
import { isCoalescingAction } from './coalescing';
import {
  getAuditActor,
  getAuditDefer,
  getCurrentTenantId,
  markSemanticAudit,
  runWithTenant,
} from '@/lib/tenant/context';
import type {
  AuditActor,
  AuditChange,
  AuditContext,
  AuditEntryInput,
  AuditPageContext,
  AuditPageRef,
  AuditValue,
} from './types';

const log = createLogger('Audit');

export const REDACTED = '[redacted]';
const VALUE_MAX = 200;
const SUMMARY_MAX = 500;
const LABEL_MAX = 200;
const PAGES_MAX = 100;
const COALESCE_WINDOW_MS = 10 * 60_000;
const VISITS_WINDOW_MS = 3 * 24 * 60 * 60_000;
const SCOPED_ENTITY_TYPES = new Set(['page', 'funnel', 'experiment']);

const truncate = (text: string, max: number) => (text.length > max ? text.slice(0, max) : text);

function isSecretField(field: string, extra: ReadonlySet<string>): boolean {
  return field.split('.').some((part) => extra.has(part) || isSecretKey(part) || isHookUrlKey(part));
}

// Credentials that ride inside any URL: userinfo, the query string (signatures, tokens), and the
// path of hook endpoints (Slack, Feishu and similar put the token there).
function redactUrl(text: string): string {
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return text;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return text.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@\s]*@/i, `$1${REDACTED}@`);
  }
  if (!url.username && !url.password && !url.search && !/hook/i.test(url.host + url.pathname)) return text;
  const auth = url.username || url.password ? `${REDACTED}@` : '';
  const path = /hook/i.test(url.host + url.pathname) ? `/${REDACTED}` : url.pathname;
  return `${url.protocol}//${auth}${url.host}${path}${url.search ? `?${REDACTED}` : ''}`;
}

function maskNested(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(maskNested);
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, isSecretField(k, new Set()) ? REDACTED : maskNested(v)]),
    );
  }
  return typeof value === 'string' ? redactUrl(value) : value;
}

function toAuditValue(value: unknown): AuditValue {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
  if (typeof value === 'string') return truncate(redactUrl(value), VALUE_MAX);
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'bigint') return value.toString();
  return truncate(JSON.stringify(maskNested(value)) ?? '', VALUE_MAX);
}

function sanitizeChange(change: AuditChange, secret: ReadonlySet<string>): AuditChange {
  const field = truncate(String(change.field), VALUE_MAX);
  if (isSecretField(field, secret)) return { field, before: REDACTED, after: REDACTED };
  return { field, before: toAuditValue(change.before), after: toAuditValue(change.after) };
}

const sameValue = (a: unknown, b: unknown) =>
  a === b || JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export function diffFields(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  opts: { secretFields?: string[] } = {},
): AuditChange[] {
  const secret = new Set(opts.secretFields ?? []);
  const fields = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  return fields
    .filter((field) => !sameValue(before[field], after[field]))
    .map((field) => sanitizeChange({ field, before: before[field] as AuditValue, after: after[field] as AuditValue }, secret));
}

export function auditContentHash(document: unknown): string {
  const text = typeof document === 'string' ? document : JSON.stringify(document ?? null);
  return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

async function loadPageRefs(tenantId: string, pageIds: string[], preferredHost?: string): Promise<AuditPageRef[]> {
  if (pageIds.length === 0) return [];
  const [urls, funnels] = await Promise.all([
    runWithTenant(tenantId, () => loadPageEntryUrls(pageIds, preferredHost)),
    (getBasePrisma() as any).funnel.findMany({ where: { tenantId }, select: { id: true, steps: true, ...FUNNEL_URL_SELECT } }) as Promise<
      Array<{ id: string; steps: unknown } & FunnelUrlRow>
    >,
  ]);
  const funnelsByPage = new Map<string, string[]>();
  for (const funnel of funnels) {
    for (const pageId of new Set(stepPageIds(funnel.steps))) {
      funnelsByPage.set(pageId, [...(funnelsByPage.get(pageId) ?? []), funnel.id]);
    }
  }
  const funnelUrls = await funnelUrlsByPage(
    await withFollowedDomains(getBasePrisma(), funnels.filter((f) => pageIds.some((id) => !urls.has(id) && funnelsByPage.get(id)?.includes(f.id)))),
    (ids) => (getBasePrisma() as any).page.findMany({ where: { tenantId, id: { in: ids } }, select: { id: true, type: true } }),
  );
  return pageIds.map((pageId) => ({ pageId, url: urls.get(pageId) ?? funnelUrls.get(pageId)?.[0].href ?? null, funnelIds: funnelsByPage.get(pageId) ?? [] }));
}

// For changes that remove or detach pages: call before the change and pass the result as
// `context.pageRefs`, so the entry keeps the page's former URL and funnel.
// preferredHost picks the URL on the host that is going away (detach, domain removal).
export async function snapshotAuditPages(pageIds: string[], preferredHost?: string): Promise<AuditPageRef[]> {
  return loadPageRefs(getCurrentTenantId(), [...new Set(pageIds)].slice(0, PAGES_MAX), preferredHost);
}

async function loadVisits(tenantId: string, pageIds: string[], now: Date): Promise<Map<string, { visits: number; adVisits: number }>> {
  return countPageSessions(tenantId, pageIds, new Date(now.getTime() - VISITS_WINDOW_MS));
}

async function buildContext(
  tenantId: string,
  entry: AuditEntryInput,
  now: Date,
): Promise<AuditContext> {
  const given = entry.context?.pageRefs ?? [];
  const givenIds = new Set(given.map((r) => r.pageId));
  const ids = [...new Set([...given.map((r) => r.pageId), ...(entry.context?.pageIds ?? [])])].slice(0, PAGES_MAX);
  const missing = ids.filter((id) => !givenIds.has(id));

  let refs = new Map(given.map((r) => [r.pageId, r]));
  let visits = new Map<string, { visits: number; adVisits: number }>();
  if (ids.length > 0) {
    const [loaded, counted] = await Promise.all([
      loadPageRefs(tenantId, missing).catch((error) => {
        log.warn('audit page lookup failed', { error });
        return [] as AuditPageRef[];
      }),
      loadVisits(tenantId, ids, now).catch((error) => {
        log.warn('audit visit lookup failed', { error });
        return new Map<string, { visits: number; adVisits: number }>();
      }),
    ]);
    refs = new Map([...refs, ...loaded.map((r) => [r.pageId, r] as const)]);
    visits = counted;
  }

  const entityFunnel = [...(entry.entityType === 'funnel' && entry.entityId ? [entry.entityId] : []), ...(entry.context?.funnelIds ?? [])];
  const pages: AuditPageContext[] = ids.map((pageId) => {
    const ref = refs.get(pageId);
    const funnelIds = ref?.funnelIds ?? [];
    const funnelId = funnelIds.find((id) => entityFunnel.includes(id)) ?? funnelIds[0] ?? null;
    const counts = visits.get(pageId);
    return { pageId, url: ref?.url ?? null, funnelId, visits3d: counts?.visits ?? 0, adVisits3d: counts?.adVisits ?? 0 };
  });
  const funnelIds = [...new Set([...entityFunnel, ...ids.flatMap((id) => refs.get(id)?.funnelIds ?? [])])];
  return { scoped: pages.length > 0 || SCOPED_ENTITY_TYPES.has(entry.entityType), funnelIds, pages };
}

function actorIdentity(actor: AuditActor): string {
  return `${actor.kind}:${actor.userId ?? ''}:${actor.apiKeyId ?? ''}`;
}

interface PreparedRow {
  tenantId: string;
  occurredAt: Date;
  actorKind: string;
  actorUserId: string | null;
  apiKeyId: string | null;
  agentActionId: string | null;
  ip: string | null;
  userAgent: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  entityLabel: string | null;
  summary: string;
  changes: AuditChange[] | null;
  requestPath: string | null;
  coalesceKey: string | null;
}

function prepare(entry: AuditEntryInput): PreparedRow {
  const actor = getAuditActor();
  const changes = entry.changes?.length ? entry.changes.map((c) => sanitizeChange(c, new Set())) : null;
  return {
    tenantId: getCurrentTenantId(),
    occurredAt: new Date(),
    actorKind: actor.kind,
    actorUserId: actor.userId ?? null,
    apiKeyId: actor.apiKeyId ?? null,
    agentActionId: actor.agentActionId ?? null,
    ip: actor.ip ?? null,
    userAgent: actor.userAgent ?? null,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId ?? null,
    entityLabel: entry.entityLabel ? truncate(entry.entityLabel, LABEL_MAX) : null,
    summary: truncate(entry.summary, SUMMARY_MAX),
    changes,
    requestPath: actor.requestPath ?? null,
    coalesceKey: entry.coalesce && isCoalescingAction(entry.action) && entry.entityId ? `${entry.action}:${actorIdentity(actor)}:${entry.entityId}` : null,
  };
}

function mergeChanges(first: AuditChange[] | null, latest: AuditChange[] | null): AuditChange[] | null {
  if (!first?.length) return latest;
  if (!latest?.length) return first;
  const merged = first.map((c) => ({ ...c }));
  for (const change of latest) {
    const prior = merged.find((c) => c.field === change.field);
    if (prior) prior.after = change.after;
    else merged.push(change);
  }
  return merged;
}

export type AuditWrittenHook = (tenantId: string, entry: { action: string; entityType: string; entityId: string | null }) => void;

let auditWrittenHook: AuditWrittenHook | undefined;

// Injected at composition time, so this module never loads what reacts to new entries.
export function setAuditWrittenHook(hook: AuditWrittenHook | undefined): void {
  auditWrittenHook = hook;
}

function notifyWritten(row: PreparedRow): void {
  try {
    auditWrittenHook?.(row.tenantId, { action: row.action, entityType: row.entityType, entityId: row.entityId });
  } catch (error) {
    log.warn('audit written hook failed', { action: row.action, error });
  }
}

async function write(row: PreparedRow, entry: AuditEntryInput): Promise<void> {
  const db = getBasePrisma() as any;
  if (row.coalesceKey) {
    const prior = await db.auditLog.findFirst({
      where: {
        tenantId: row.tenantId,
        coalesceKey: row.coalesceKey,
        occurredAt: { gte: new Date(row.occurredAt.getTime() - COALESCE_WINDOW_MS) },
      },
      orderBy: { occurredAt: 'desc' },
      select: { id: true, changes: true },
    });
    if (prior) {
      await db.auditLog.update({
        where: { id: prior.id },
        data: {
          occurredAt: row.occurredAt,
          summary: row.summary,
          entityLabel: row.entityLabel,
          changes: mergeChanges(prior.changes as AuditChange[] | null, row.changes) ?? undefined,
        },
      });
      return;
    }
  }
  const context = await buildContext(row.tenantId, entry, row.occurredAt);
  await db.auditLog.create({ data: { ...row, changes: row.changes ?? undefined, context } });
  notifyWritten(row);
}

const pending = new Set<Promise<void>>();
const chains = new Map<string, Promise<void>>();

function schedule(row: PreparedRow, entry: AuditEntryInput): void {
  const ownDb = getRequestDb() !== undefined;
  const run = () => (ownDb
    ? runWithRequestDb(async () => {
      try {
        await write(row, entry);
      } finally {
        await disposeRequestDb();
      }
    })
    : write(row, entry));

  const key = row.coalesceKey;
  const previous = key ? chains.get(key) : undefined;
  const task: Promise<void> = (previous ? previous.then(run) : run()).catch((error) => {
    log.error('audit write failed', { action: row.action, entityType: row.entityType, entityId: row.entityId, error });
  });
  pending.add(task);
  if (key) chains.set(key, task);
  void task.finally(() => {
    pending.delete(task);
    if (key && chains.get(key) === task) chains.delete(key);
  });
  getAuditDefer()?.(task);
}

// Synchronous for the caller: the row is written after the response (waitUntil on Workers) and a
// failure is only logged, so recording never fails or slows the change it describes.
export function recordAudit(entry: AuditEntryInput): void {
  try {
    markSemanticAudit();
    schedule(prepare(entry), entry);
  } catch (error) {
    log.error('audit entry not recorded', { action: entry?.action, error });
  }
}

// A read made only for an audit entry: a failure is logged and gives the fallback, so it never
// fails the change being recorded.
export async function auditOnlyRead<T>(read: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await read();
  } catch (error) {
    log.warn('audit read failed', { error });
    return fallback;
  }
}

export async function flushAuditForTests(): Promise<void> {
  while (pending.size > 0) await Promise.all([...pending]);
}
