import { CORE_FUNNEL_TAB_IDS, type CoreFunnelTabId } from '@/lib/dashboard/funnel-tab-ids';
import type { MenuItem } from '@/lib/plugins/types';

export interface FunnelTab {
  id: string;
  label: string;
  href: string;
}

const LABELS: Record<CoreFunnelTabId, string> = {
  overview: 'Overview',
  pages: 'Pages',
  analytics: 'Analytics',
  marketing: 'Marketing',
  experiment: 'Experiment',
  'custom-code': 'Custom Code',
  settings: 'Settings',
};

export function buildFunnelTabs(funnelId: string, appended: MenuItem[], granted: ReadonlySet<string>): FunnelTab[] {
  const core = CORE_FUNNEL_TAB_IDS.map((id) => ({
    id: id as string,
    label: LABELS[id],
    href: id === 'overview' ? `/funnel/${funnelId}` : `/funnel/${funnelId}/${id}`,
  }));
  const plugin = appended
    .filter((item) => !item.feature || granted.has(item.feature))
    .map((item) => ({ id: item.id, label: item.label, href: item.href.replace('[funnelId]', funnelId) }));
  const at = core.findIndex((t) => t.id === 'custom-code');
  return [...core.slice(0, at), ...plugin, ...core.slice(at)];
}
