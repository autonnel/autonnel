import type { VisibleFunnels } from '@/lib/plugins/types';
import { resolveVisibleFunnels } from '@/lib/policy/visible-funnels';
import { AUDIT_EXPORT_MAX, makeAuditRepository, type AuditRepository } from './repository';
import { scopeAuditView, toAuditFilter, type AuditQuery } from './query';
import type { AuditEntryView } from './types';

export interface AuditReadDeps {
  repository: Pick<AuditRepository, 'list' | 'exportRows'>;
  visibleFunnels: (userId: string) => Promise<VisibleFunnels>;
  now: () => Date;
}

const defaultDeps = (): AuditReadDeps => ({
  repository: makeAuditRepository(),
  visibleFunnels: (userId) => resolveVisibleFunnels({ id: userId }),
  now: () => new Date(),
});

export interface AuditLogPage {
  rows: AuditEntryView[];
  nextCursor: string | null;
  range: { from: string; to: string };
}

export async function listAuditLog(query: AuditQuery, userId: string, deps: AuditReadDeps = defaultDeps()): Promise<AuditLogPage> {
  const filter = toAuditFilter(query, deps.now());
  const visible = await deps.visibleFunnels(userId);
  const page = await deps.repository.list(filter, { visible });
  return {
    rows: page.rows.map((r) => scopeAuditView(r, visible)),
    nextCursor: page.nextCursor,
    range: { from: filter.from.toISOString(), to: filter.to.toISOString() },
  };
}

export async function exportAuditLog(
  query: AuditQuery,
  userId: string,
  deps: AuditReadDeps = defaultDeps(),
): Promise<{ rows: AuditEntryView[]; truncated: boolean; from: Date; to: Date }> {
  const { cursor: _cursor, limit: _limit, ...filter } = toAuditFilter(query, deps.now());
  const visible = await deps.visibleFunnels(userId);
  // One row past the cap tells whether the export was cut.
  const rows = await deps.repository.exportRows(filter, { visible }, AUDIT_EXPORT_MAX + 1);
  return {
    rows: rows.slice(0, AUDIT_EXPORT_MAX).map((r) => scopeAuditView(r, visible)),
    truncated: rows.length > AUDIT_EXPORT_MAX,
    from: filter.from,
    to: filter.to,
  };
}
