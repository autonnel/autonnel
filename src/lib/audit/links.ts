import type { AuditContext } from './types';

export const AUDIT_LOG_PATH = '/settings/audit-log';

export function auditHistoryHref(entityType: string, entityId: string): string {
  const params = new URLSearchParams({ entityType, entityId, range: '365d' });
  return `${AUDIT_LOG_PATH}?${params.toString()}`;
}

const SETTINGS_HREF: Record<string, string> = {
  user: '/settings/users',
  invitation: '/settings/users',
  role: '/settings/permissions',
  api_key: '/settings/api-keys',
  tag_key: '/settings/tags',
  tag_value: '/settings/tags',
  payment_account: '/payment',
  watch: '/agent/watches',
  goal: '/agent/watches',
  agent_settings: '/settings/agent',
};

export function auditEntityHref(entry: {
  action?: string;
  entityType: string;
  entityId: string | null;
  context: AuditContext | null;
}): string | null {
  const id = entry.entityId ? encodeURIComponent(entry.entityId) : null;
  switch (entry.entityType) {
    case 'page':
      return id && `/page/${id}`;
    case 'funnel':
      return id && `/funnel/${id}`;
    case 'order':
      return id ? `/orders/${id}` : '/orders';
    case 'ad_account':
      return id && `/marketing/${id}`;
    case 'experiment': {
      const funnelId = entry.context?.funnelIds[0];
      return funnelId ? `/funnel/${encodeURIComponent(funnelId)}/experiment` : null;
    }
    case 'domain':
      return id && `/pages/domains/${id}`;
    default:
      if (entry.action === 'agent.access_changed') return '/settings/api-keys';
      return SETTINGS_HREF[entry.entityType] ?? null;
  }
}
