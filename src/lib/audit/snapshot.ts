import { createLogger } from '@/lib/logger';
import { stepPageIds } from '@/lib/dashboard/domain-filter';
import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { auditContentHash, diffFields, recordAudit, snapshotAuditPages } from './record';
import type { AppendAuditAction } from './coalescing';
import type { AuditChange, AuditContextInput, AuditValue } from './types';

const log = createLogger('Audit');
const PAGES_MAX = 100;

// Read before a change that moves or removes pages, so the entry keeps the pages' former URL and
// funnels. A failed lookup falls back to page ids resolved after the change.
export async function auditPagesBefore(pageIds: string[], preferredHost?: string): Promise<AuditContextInput> {
  const ids = [...new Set(pageIds)];
  if (ids.length === 0) return { pageIds: [] };
  try {
    return { pageIds: ids, pageRefs: await snapshotAuditPages(ids, preferredHost) };
  } catch (error) {
    log.warn('audit page snapshot failed', { error });
    return { pageIds: ids };
  }
}

export async function auditFunnelBefore(funnelId: string): Promise<{ name: string | null; pageIds: string[] }> {
  try {
    const row = (await getTenantPrisma().funnel.findFirst({ where: { id: funnelId }, select: { name: true, steps: true } })) as
      | { name: string; steps: unknown }
      | null;
    return { name: row?.name ?? null, pageIds: [...new Set(stepPageIds(row?.steps))] };
  } catch (error) {
    log.warn('audit funnel lookup failed', { error });
    return { name: null, pageIds: [] };
  }
}

export async function auditDomainBefore(domainId: string): Promise<{ host: string | null; pageIds: string[] }> {
  try {
    const row = (await getTenantPrisma().domain.findFirst({
      where: { id: domainId },
      select: { host: true, pages: { select: { pageId: true }, take: PAGES_MAX } },
    })) as { host: string; pages: Array<{ pageId: string }> } | null;
    return { host: row?.host ?? null, pageIds: row?.pages.map((p) => p.pageId) ?? [] };
  } catch (error) {
    log.warn('audit domain lookup failed', { error });
    return { host: null, pageIds: [] };
  }
}

// Large or structured values (content, settings) are compared and shown by hash.
export function auditHashOrNull(value: unknown): AuditValue {
  return value === null || value === undefined ? null : auditContentHash(value);
}

export function prefixFields(prefix: string, value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [`${prefix}.${k}`, v]));
  }
  return {};
}

// Asset uploads and imports change what the page shows without a document save; they fold into
// the same coalesced content entry as the editor's saves.
export function recordPageContentChange(page: { id: string; name?: string | null }, summary: string, change: AuditChange): void {
  recordAudit({
    action: 'page.content_saved',
    entityType: 'page',
    entityId: page.id,
    entityLabel: page.name ?? null,
    summary,
    changes: [change],
    context: { pageIds: [page.id] },
    coalesce: true,
  });
}

// Domain entries carry the domain's attached pages (as they are now, or `pages` captured before a
// removal). Settings changes are recorded with the tab as the field prefix, e.g. `branding.storeName`.
export async function recordDomainAudit(input: {
  action: AppendAuditAction;
  domainId: string;
  summary: (host: string) => string;
  changes?: AuditChange[];
  host?: string | null;
  pages?: AuditContextInput;
}): Promise<void> {
  try {
    const domain = input.pages && input.host !== undefined ? null : await auditDomainBefore(input.domainId);
    const host = input.host ?? domain?.host ?? null;
    recordAudit({
      action: input.action,
      entityType: 'domain',
      entityId: input.domainId,
      entityLabel: host,
      summary: input.summary(host ?? input.domainId),
      changes: input.changes,
      context: input.pages ?? { pageIds: domain?.pageIds ?? [] },
    });
  } catch (error) {
    log.error('audit entry not recorded', { action: input.action, error });
  }
}

export async function recordDomainSettings(
  domainId: string,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  host?: string,
): Promise<void> {
  try {
    const changes = diffFields(before, after);
    if (changes.length === 0) return;
    const tabs = [...new Set(changes.map((c) => c.field.split('.')[0]))].join(', ');
    await recordDomainAudit({ action: 'domain.settings_changed', domainId, host, changes, summary: (h) => `Changed ${tabs} settings of ${h}` });
  } catch (error) {
    log.error('audit entry not recorded', { action: 'domain.settings_changed', error });
  }
}
