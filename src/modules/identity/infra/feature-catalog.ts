import type { FeatureCatalogPort } from '../application/ports/outbound';
import { pluginFeatureGrantKeys } from '../../shared-kernel/plugin-features';

// ROLES/ROLE_FEATURES live in Postgres; this list does NOT.
export const FEATURES = Object.freeze([
  'OVERVIEW',
  'PAGES',
  'PAGES_CREATE',
  'PAGES_DELETE',
  'PAGES_LOCK',
  'FUNNELS',
  'ORDERS',
  'ORDERS_REFUND',
  'ORDERS_EMAILS',
  'TRANSACTIONS',
  'PAYMENT',
  'MARKETING',
  'MARKETPLACE',
  'ANALYTICS',
  'API_KEYS',
  'SETTINGS',
  'SETTINGS_USERS',
  'SETTINGS_LOCALIZATION',
  'SETTINGS_CURRENCY',
  'SETTINGS_STORAGE',
  'SETTINGS_EMAIL',
  'SETTINGS_PAYMENT',
  'SETTINGS_ECOMMERCE',
  'SETTINGS_RECALL',
  'SETTINGS_LLM',
  'SETTINGS_GOOGLE_MAPS',
  'SETTINGS_NOTIFICATIONS',
  'SETTINGS_AI_CONVERSION_ANALYSIS',
  'SETTINGS_MAINTENANCE',
  'SETTINGS_BROWSER_RENDERING',
  'SETTINGS_DOMAINS',
  'SETTINGS_COUPON',
  'SETTINGS_ADS',
  'SETTINGS_TAGS',
  'SETTINGS_LOGS',
  'SETTINGS_AUDIT',
  'AGENT',
  'SETTINGS_AGENT',
  'AGENT_WATCHES',
  'PERMISSIONS',
] as const);

export type StaticFeatureKey = (typeof FEATURES)[number];

const CORE_KEYS: ReadonlySet<string> = new Set(FEATURES);

// Core keys plus whatever the registered plugins declare; plugins register at startup, so read per call.
export class StaticFeatureCatalog implements FeatureCatalogPort {
  allKeys(): ReadonlySet<string> {
    const pluginKeys = pluginFeatureGrantKeys();
    return pluginKeys.length === 0 ? CORE_KEYS : new Set([...CORE_KEYS, ...pluginKeys]);
  }
}
