import type { VisibleFunnels } from '@/lib/plugins/types';
import type { AuditContext } from './types';

// Readers limited to some funnels see tenant-wide entries and entries touching one of their
// funnels. Entries without a context are hidden from them.
export function auditVisibilityWhere(visible: VisibleFunnels): Record<string, unknown> | null {
  if (visible.all) return null;
  return {
    OR: [
      { context: { path: ['scoped'], equals: false } },
      ...visible.funnelIds.map((id) => ({ context: { path: ['funnelIds'], array_contains: [id] } })),
    ],
  };
}

export function isAuditEntryVisible(context: AuditContext | null | undefined, visible: VisibleFunnels): boolean {
  if (visible.all) return true;
  if (!context) return false;
  if (!context.scoped) return true;
  return context.funnelIds.some((id) => visible.funnelIds.includes(id));
}
