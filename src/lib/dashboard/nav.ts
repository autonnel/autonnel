import { FEATURES, type FeatureId } from '@/lib/rbac/config';
import { IS_OVERLAY } from './overlay';

// `features` is any-of: the item is shown when the user holds at least one of them. Each page
// guards with the same list, so the menu and the page never disagree.
export interface NavChild {
  id: string;
  label: string;
  href: string;
  features: FeatureId[];
}

export interface NavGroup {
  id: string;
  label: string;
  href?: string;
  features?: FeatureId[];
  children?: NavChild[];
  // Plugin submenu items go before this child instead of at the end.
  appendBefore?: string;
  // Not part of overlay deployments (their routes are not injected there).
  ossOnly?: boolean;
}

export const WORKSPACE_NAV: NavGroup[] = [
  { id: 'overview', label: 'Overview', href: '/overview', features: [FEATURES.OVERVIEW] },
  {
    id: 'funnels',
    label: 'Funnels',
    children: [
      { id: 'funnels.funnels', label: 'Funnels', href: '/funnels', features: [FEATURES.FUNNELS] },
      { id: 'funnels.pages', label: 'Pages', href: '/pages', features: [FEATURES.PAGES] },
    ],
  },
  {
    id: 'orders',
    label: 'Orders',
    children: [
      { id: 'orders.orders', label: 'Orders', href: '/orders', features: [FEATURES.ORDERS] },
      { id: 'orders.emails', label: 'Emails', href: '/orders/emails', features: [FEATURES.ORDERS_EMAILS] },
    ],
  },
  {
    id: 'payment',
    label: 'Payment',
    children: [
      { id: 'payment.payment', label: 'Payment', href: '/payment', features: [FEATURES.PAYMENT] },
      { id: 'payment.transactions', label: 'Transactions', href: '/transactions', features: [FEATURES.TRANSACTIONS] },
    ],
  },
  { id: 'marketing', label: 'Marketing', href: '/marketing', features: [FEATURES.MARKETING] },
  { id: 'marketplace', label: 'Marketplace', href: '/marketplace', features: [FEATURES.MARKETPLACE], ossOnly: true },
  {
    id: 'analytics',
    label: 'Analytics',
    appendBefore: 'analytics.currency',
    children: [
      { id: 'analytics.overview', label: 'Overview', href: '/analytics', features: [FEATURES.ANALYTICS] },
      { id: 'analytics.pages', label: 'Page data', href: '/analytics/pages', features: [FEATURES.ANALYTICS] },
      { id: 'analytics.interest', label: 'Interest', href: '/analytics/interest', features: [FEATURES.ANALYTICS] },
      { id: 'analytics.watches', label: 'Watches', href: '/agent/watches', features: [FEATURES.AGENT_WATCHES] },
      { id: 'analytics.currency', label: 'Currency', href: '/analytics/currency', features: [FEATURES.SETTINGS_CURRENCY] },
    ],
  },
];

export const SETTINGS_NAV: NavGroup = {
  id: 'settings',
  label: 'Settings',
  children: [
    { id: 'settings.domains', label: 'Domains & brands', href: '/pages?tab=domains', features: [FEATURES.SETTINGS_DOMAINS] },
    { id: 'settings.localization', label: 'Localization', href: '/settings/localization', features: [FEATURES.SETTINGS_LOCALIZATION] },
    { id: 'settings.storage', label: 'Storage', href: '/settings/storage', features: [FEATURES.SETTINGS_STORAGE] },
    { id: 'settings.llm', label: 'LLM', href: '/settings/llm', features: [FEATURES.SETTINGS_LLM] },
    { id: 'settings.agent', label: 'Agent', href: '/settings/agent', features: [FEATURES.SETTINGS_AGENT] },
    { id: 'settings.notifications', label: 'Notifications', href: '/settings/notifications', features: [FEATURES.SETTINGS_NOTIFICATIONS] },
    { id: 'settings.ai-conversion-analysis', label: 'AI Conversion Analysis', href: '/settings/ai-conversion-analysis', features: [FEATURES.SETTINGS_AI_CONVERSION_ANALYSIS] },
    {
      id: 'settings.integrations',
      label: 'Integrations',
      href: '/settings/integrations',
      features: [FEATURES.SETTINGS_GOOGLE_MAPS, FEATURES.SETTINGS_BROWSER_RENDERING],
    },
    { id: 'settings.ads', label: 'Ads', href: '/settings/ads', features: [FEATURES.SETTINGS_ADS] },
    { id: 'settings.email-templates', label: 'Email Templates', href: '/settings/email-templates', features: [FEATURES.SETTINGS_EMAIL] },
    { id: 'settings.ecommerce', label: 'Headless Ecommerce', href: '/settings/ecommerce', features: [FEATURES.SETTINGS_ECOMMERCE] },
    { id: 'settings.recall', label: 'Recall', href: '/settings/recall', features: [FEATURES.SETTINGS_RECALL] },
    { id: 'settings.coupons', label: 'Coupons', href: '/settings/coupons', features: [FEATURES.SETTINGS_COUPON] },
    { id: 'settings.tags', label: 'Tags', href: '/settings/tags', features: [FEATURES.SETTINGS_TAGS] },
    { id: 'settings.users', label: 'Users', href: '/settings/users', features: [FEATURES.SETTINGS_USERS] },
    { id: 'settings.permissions', label: 'Roles & Permissions', href: '/settings/permissions', features: [FEATURES.PERMISSIONS] },
    { id: 'settings.api-keys', label: 'API Keys', href: '/settings/api-keys', features: [FEATURES.API_KEYS] },
    { id: 'settings.logs', label: 'Logs', href: '/settings/logs', features: [FEATURES.SETTINGS_LOGS] },
    { id: 'settings.audit-log', label: 'Audit log', href: '/settings/audit-log', features: [FEATURES.SETTINGS_AUDIT] },
  ],
};

export function findNavById(id: string): { group?: NavGroup; child?: NavChild } {
  if (!id) return {};
  const all: NavGroup[] = [...WORKSPACE_NAV, SETTINGS_NAV];
  for (const group of all) {
    if (group.id === id) return { group };
    if (group.children) {
      for (const child of group.children) {
        if (child.id === id) return { group, child };
      }
    }
  }
  return {};
}

export function canSeeNavItem(item: { features?: FeatureId[] }, granted: ReadonlySet<string>): boolean {
  return !!item.features?.some((f) => granted.has(f));
}

export function navVisibility(granted: ReadonlySet<string>, overlay: boolean = IS_OVERLAY): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const group of [...WORKSPACE_NAV, SETTINGS_NAV]) {
    const children = group.children ?? [];
    const available = !(overlay && group.ossOnly);
    for (const child of children) out[child.id] = available && canSeeNavItem(child, granted);
    out[group.id] =
      available && (group.features ? canSeeNavItem(group, granted) : children.some((child) => out[child.id]));
  }
  return out;
}

export function firstAccessibleHref(
  granted: ReadonlySet<string>,
  groups: NavGroup[] = [...WORKSPACE_NAV, SETTINGS_NAV],
  overlay: boolean = IS_OVERLAY,
): string | null {
  for (const group of groups) {
    if (overlay && group.ossOnly) continue;
    if (group.href && canSeeNavItem(group, granted)) return group.href;
    const child = group.children?.find((c) => canSeeNavItem(c, granted));
    if (child) return child.href;
  }
  return null;
}
