import { readEnv } from '@/lib/runtime/env';
import { getPermissionsAdminIdsRaw } from '@/lib/config/keys';
import { getPluginFeatures } from '@/modules/shared-kernel/plugin-features';

export const FEATURES = {
  OVERVIEW: 'overview',
  PAGES: 'pages',
  FUNNELS: 'funnels',
  MARKETING: 'marketing',
  MARKETPLACE: 'marketplace',
  PAYMENT: 'payment',
  TRANSACTIONS: 'transactions',
  ORDERS: 'orders',
  ANALYTICS: 'analytics',
  PERMISSIONS: 'permissions',
  API_KEYS: 'api-keys',

  PAGES_CREATE: 'pages.create',
  PAGES_DELETE: 'pages.delete',
  PAGES_LOCK: 'pages.lock',

  ORDERS_REFUND: 'orders.refund',
  ORDERS_EMAILS: 'orders.emails',

  SETTINGS: 'settings',
  SETTINGS_USERS: 'settings.users',
  SETTINGS_LOCALIZATION: 'settings.localization',
  SETTINGS_CURRENCY: 'settings.currency',
  SETTINGS_STORAGE: 'settings.storage',
  SETTINGS_DOMAINS: 'settings.domains',
  SETTINGS_EMAIL: 'settings.email',
  SETTINGS_PAYMENT: 'settings.payment',
  SETTINGS_ECOMMERCE: 'settings.ecommerce',
  SETTINGS_RECALL: 'settings.recall',
  SETTINGS_COUPON: 'settings.coupon',
  SETTINGS_LLM: 'settings.llm',
  SETTINGS_GOOGLE_MAPS: 'settings.google-maps',
  SETTINGS_NOTIFICATIONS: 'settings.notifications',
  SETTINGS_AI_CONVERSION_ANALYSIS: 'settings.ai-conversion-analysis',
  SETTINGS_MAINTENANCE: 'settings.maintenance',
  SETTINGS_BROWSER_RENDERING: 'settings.browser-rendering',
  SETTINGS_ADS: 'settings.ads',
  SETTINGS_TAGS: 'settings.tags',
  SETTINGS_LOGS: 'settings.logs',
  SETTINGS_AUDIT: 'settings.audit',
  AGENT: 'agent',
  SETTINGS_AGENT: 'settings.agent',
  AGENT_WATCHES: 'agent.watches',
} as const;

export type FeatureId = (typeof FEATURES)[keyof typeof FEATURES];

export const FEATURE_LABELS: Record<FeatureId, string> = {
  [FEATURES.OVERVIEW]: 'Overview',
  [FEATURES.PAGES]: 'Pages',
  [FEATURES.FUNNELS]: 'Funnels',
  [FEATURES.MARKETING]: 'Marketing',
  [FEATURES.MARKETPLACE]: 'Marketplace',
  [FEATURES.PAYMENT]: 'Payment',
  [FEATURES.TRANSACTIONS]: 'Transactions',
  [FEATURES.ORDERS]: 'Orders',
  [FEATURES.ANALYTICS]: 'Analytics',
  [FEATURES.PERMISSIONS]: 'Permissions',
  [FEATURES.API_KEYS]: 'API Keys',

  [FEATURES.PAGES_CREATE]: 'Pages: Create',
  [FEATURES.PAGES_DELETE]: 'Pages: Delete',
  [FEATURES.PAGES_LOCK]: 'Pages: Lock',

  [FEATURES.ORDERS_REFUND]: 'Orders: Refund',
  [FEATURES.ORDERS_EMAILS]: 'Orders: Emails',

  [FEATURES.SETTINGS]: 'Settings: Plugins',
  [FEATURES.SETTINGS_USERS]: 'Settings: Users',
  [FEATURES.SETTINGS_LOCALIZATION]: 'Settings: Localization',
  [FEATURES.SETTINGS_CURRENCY]: 'Analytics: Currency',
  [FEATURES.SETTINGS_STORAGE]: 'Settings: Storage',
  [FEATURES.SETTINGS_DOMAINS]: 'Domains & brands',
  [FEATURES.SETTINGS_EMAIL]: 'Settings: Email',
  [FEATURES.SETTINGS_PAYMENT]: 'Settings: Payment',
  [FEATURES.SETTINGS_ECOMMERCE]: 'Settings: Ecommerce',
  [FEATURES.SETTINGS_RECALL]: 'Settings: Recall',
  [FEATURES.SETTINGS_COUPON]: 'Settings: Coupon',
  [FEATURES.SETTINGS_LLM]: 'Settings: LLM',
  [FEATURES.SETTINGS_GOOGLE_MAPS]: 'Settings: Google Maps',
  [FEATURES.SETTINGS_NOTIFICATIONS]: 'Settings: Notifications',
  [FEATURES.SETTINGS_AI_CONVERSION_ANALYSIS]: 'Settings: AI Conversion Analysis',
  [FEATURES.SETTINGS_MAINTENANCE]: 'Domains: Maintenance',
  [FEATURES.SETTINGS_BROWSER_RENDERING]: 'Settings: Browser Rendering',
  [FEATURES.SETTINGS_ADS]: 'Settings: Ads',
  [FEATURES.SETTINGS_TAGS]: 'Settings: Tags',
  [FEATURES.SETTINGS_LOGS]: 'Settings: Logs',
  [FEATURES.SETTINGS_AUDIT]: 'Settings: Audit log',
  [FEATURES.AGENT]: 'Agent',
  [FEATURES.SETTINGS_AGENT]: 'Settings: Agent',
  [FEATURES.AGENT_WATCHES]: 'Agent: Watches',
};

export const FEATURE_DESCRIPTIONS: Record<FeatureId, string> = {
  [FEATURES.OVERVIEW]: 'Access the Overview dashboard (revenue, setup tasks, activity feed)',
  [FEATURES.PAGES]: 'Access the Pages top-level menu',
  [FEATURES.FUNNELS]: 'Access the Funnels top-level menu',
  [FEATURES.MARKETING]: 'Access the Marketing top-level menu',
  [FEATURES.MARKETPLACE]: 'Browse plugins and templates sold on autonnel.com',
  [FEATURES.PAYMENT]: 'Access the Payment top-level menu',
  [FEATURES.TRANSACTIONS]: 'View payment transactions',
  [FEATURES.ORDERS]: 'Access the Orders top-level menu',
  [FEATURES.ANALYTICS]: 'Access the Analytics top-level menu',
  [FEATURES.PERMISSIONS]: 'Manage roles and permissions (admin-only)',
  [FEATURES.API_KEYS]: 'Create and revoke your own API keys (each key acts with its creator\'s permissions); with Settings: Users, see and revoke everyone\'s keys',

  [FEATURES.PAGES_CREATE]: 'Create and duplicate pages',
  [FEATURES.PAGES_DELETE]: 'Delete pages',
  [FEATURES.PAGES_LOCK]: 'Lock and unlock pages',

  [FEATURES.ORDERS_REFUND]: 'Refund orders',
  [FEATURES.ORDERS_EMAILS]: 'View and resend order emails',

  [FEATURES.SETTINGS]: 'Configure settings panels added by plugins (e.g. Voluum)',
  [FEATURES.SETTINGS_USERS]: 'Invite users and manage invitations',
  [FEATURES.SETTINGS_LOCALIZATION]: 'Set the site-wide default timezone',
  [FEATURES.SETTINGS_CURRENCY]: 'Set the reporting currency and exchange rates',
  [FEATURES.SETTINGS_STORAGE]: 'Configure S3 / CDN storage and static domain',
  [FEATURES.SETTINGS_DOMAINS]: 'Bind domains and manage each brand: store name, logo, favicon, email sender, custom code and search indexing',
  [FEATURES.SETTINGS_EMAIL]: 'Manage email config and templates',
  [FEATURES.SETTINGS_PAYMENT]: 'Create, edit and delete payment accounts (Payment menu) and bind them to domains (account page or domain Payment tab); without it both are read-only',
  [FEATURES.SETTINGS_ECOMMERCE]: 'Manage ecommerce backend (Shopify, WooCommerce)',
  [FEATURES.SETTINGS_RECALL]: 'Configure abandoned cart recall',
  [FEATURES.SETTINGS_COUPON]: 'Manage coupons',
  [FEATURES.SETTINGS_LLM]: 'Configure OpenAI-compatible LLM (base URL, API key, model)',
  [FEATURES.SETTINGS_GOOGLE_MAPS]: 'Manage Google Maps API key',
  [FEATURES.SETTINGS_NOTIFICATIONS]: 'Configure notification channel pairings (email, Slack, webhook) that route MQ events',
  [FEATURES.SETTINGS_AI_CONVERSION_ANALYSIS]: 'Configure AI conversion analysis prompt and frequency',
  [FEATURES.SETTINGS_MAINTENANCE]: 'Take a domain offline for maintenance and set its bypass password',
  [FEATURES.SETTINGS_BROWSER_RENDERING]: 'Configure Cloudflare Browser Rendering for higher-fidelity page imports and the render_page tool',
  [FEATURES.SETTINGS_ADS]: 'Configure ad platform OAuth apps and connected ad accounts',
  [FEATURES.SETTINGS_TAGS]: 'Create and edit tag keys, and rename, move or delete tag values',
  [FEATURES.SETTINGS_LOGS]: 'View the system activity log',
  [FEATURES.SETTINGS_AUDIT]: 'View the audit log of changes made in the admin',
  [FEATURES.AGENT]: 'Use the assistant chat on every dashboard page.',
  [FEATURES.SETTINGS_AGENT]: "Choose the assistant's model and see its usage.",
  [FEATURES.AGENT_WATCHES]: 'Create and manage scheduled watches and see the Watches page',
};

// roles.grants stores the identity catalog's UPPER_SNAKE keys; FeatureId is the lower.dotted form the
// dashboard uses. Every write goes through toGrantKey, every read through fromGrantKey.
export function toGrantKey(feature: string): string {
  return feature.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
}

function normalizeFeatureKey(key: string): string {
  return key.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

const CORE_FEATURE_IDS = Object.values(FEATURES) as FeatureId[];

const CORE_FEATURE_BY_NORMALIZED_KEY: ReadonlyMap<string, FeatureId> = new Map(
  CORE_FEATURE_IDS.map((feature) => [normalizeFeatureKey(feature), feature])
);

// Plugin features are registered at startup, so every lookup below reads them lazily. Their ids are
// typed as FeatureId at the boundary; callers only ever compare them as strings.
export function allFeatureIds(): FeatureId[] {
  return [...CORE_FEATURE_IDS, ...getPluginFeatures().map((f) => f.id as FeatureId)];
}

export function featureLabel(id: string): string {
  return FEATURE_LABELS[id as FeatureId] ?? getPluginFeatures().find((f) => f.id === id)?.label ?? id;
}

export function featureDescription(id: string): string {
  return FEATURE_DESCRIPTIONS[id as FeatureId] ?? getPluginFeatures().find((f) => f.id === id)?.description ?? '';
}

export function fromGrantKey(raw: string): FeatureId | null {
  const key = normalizeFeatureKey(raw);
  const core = CORE_FEATURE_BY_NORMALIZED_KEY.get(key);
  if (core) return core;
  const plugin = getPluginFeatures().find((f) => normalizeFeatureKey(f.id) === key);
  return plugin ? (plugin.id as FeatureId) : null;
}

export function grantsToFeatureIds(grants: readonly string[]): FeatureId[] {
  const out = new Set<FeatureId>();
  for (const g of grants) {
    const id = fromGrantKey(g);
    if (id) out.add(id);
  }
  return [...out];
}

export const NAV_FEATURE_MAP: Record<string, FeatureId> = {
  overview: FEATURES.OVERVIEW,
  pages: FEATURES.PAGES,
  funnels: FEATURES.FUNNELS,
  marketing: FEATURES.MARKETING,
  marketplace: FEATURES.MARKETPLACE,
  payment: FEATURES.PAYMENT,
  orders: FEATURES.ORDERS,
  analytics: FEATURES.ANALYTICS,
  settings: FEATURES.SETTINGS,
  permissions: FEATURES.PERMISSIONS,
};

export const VIRTUAL_ADMIN_ROLE_ID = '__admin__';
export const VIRTUAL_ADMIN_ROLE_NAME = 'Admin';

function parseIds(raw: string | undefined): string[] {
  return (raw || '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
}

// Sync env-only for callers that cannot await (e.g. Sidebar.astro frontmatter).
export function getPermissionAdminIds(): string[] {
  return parseIds(readEnv('PERMISSIONS_ADMIN_USER_IDS'));
}

export async function getPermissionAdminIdsAsync(): Promise<string[]> {
  const raw = await getPermissionsAdminIdsRaw();
  return parseIds(raw);
}
