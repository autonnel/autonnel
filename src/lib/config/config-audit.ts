import { AsyncLocalStorage } from 'node:async_hooks';
import { diffFields, recordAudit, REDACTED } from '@/lib/audit/record';
import type { AuditChange } from '@/lib/audit/types';
import { SecretRef } from '@/modules/platform/domain/config-entry';

// Keys the system writes for its own bookkeeping (run stamps, cached results, one-time migration
// markers, the setup wizard flag). They are not operator settings, so writing them is not logged.
export const INTERNAL_CONFIG_KEYS: ReadonlySet<string> = new Set([
  'notifications.conversion_analysis.last_run_at',
  'notifications.conversion_analysis.last_result',
  'pages.domain_backfill_done',
  'pages.default_domain_backfill_done',
  'domains.noindex_inherit_done',
  'setup.completed',
  'ecommerce.shopify_token',
]);

// Written through code that records its own semantic entry (agent.*), so config.changed would repeat it.
export const CONFIG_KEYS_WITH_OWN_ENTRY: ReadonlySet<string> = new Set(['agent.access', 'agent.model', 'agent.probe_secret']);

// Credentials as a whole although no word in the key says so.
const WHOLE_SECRET_KEYS: ReadonlySet<string> = new Set(['google_maps.service_account', 'notifications.slack.webhook_url']);

const MAX_DEPTH = 5;
const MAX_CHANGES = 50;

export interface StoredConfigEntry {
  value: unknown;
  isSecret: boolean;
}

export const isAuditedConfigKey = (key: string) => !INTERNAL_CONFIG_KEYS.has(key) && !CONFIG_KEYS_WITH_OWN_ENTRY.has(key);

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date);

const isSecretRef = (v: unknown) => v instanceof SecretRef || (isPlainObject(v) && '__secretRef' in v);

// Array items are keyed by id or name when those are unique, so removing one item does not shift the rest.
function itemKeys(items: unknown[]): string[] {
  for (const field of ['id', 'key', 'name']) {
    const keys = items.map((item) => (isPlainObject(item) && typeof item[field] === 'string' ? (item[field] as string) : null));
    if (keys.every((k): k is string => !!k) && new Set(keys).size === keys.length) return keys;
  }
  return items.map((_, i) => String(i));
}

function flatten(value: unknown, path: string, out: Record<string, unknown>, depth = 0): Record<string, unknown> {
  if (depth < MAX_DEPTH && isPlainObject(value) && Object.keys(value).length > 0) {
    for (const [k, v] of Object.entries(value)) flatten(v, `${path}.${k}`, out, depth + 1);
  } else if (depth < MAX_DEPTH && Array.isArray(value) && value.some(isPlainObject)) {
    const keys = itemKeys(value);
    value.forEach((item, i) => flatten(item, `${path}.${keys[i]}`, out, depth + 1));
  } else {
    out[path] = value;
  }
  return out;
}

export function configChanges(key: string, before: StoredConfigEntry | null, after: unknown): AuditChange[] {
  const beforeValue = before?.value ?? null;
  const wholeSecret = before?.isSecret || WHOLE_SECRET_KEYS.has(key) || isSecretRef(beforeValue) || isSecretRef(after);
  if (wholeSecret) {
    return JSON.stringify(beforeValue) === JSON.stringify(after ?? null) ? [] : [{ field: key, before: REDACTED, after: REDACTED }];
  }
  return diffFields(flatten(beforeValue, key, {}), flatten(after ?? null, key, {})).slice(0, MAX_CHANGES);
}

interface Group {
  label: string;
  keys: string[];
  changes: AuditChange[];
}

const groups = new AsyncLocalStorage<Group>();

export function recordConfigChange(key: string, before: StoredConfigEntry | null, after: unknown): void {
  try {
    const changes = configChanges(key, before, after);
    if (changes.length === 0) return;
    const group = groups.getStore();
    if (group) {
      group.keys.push(key);
      group.changes.push(...changes);
      return;
    }
    const cleared = after === null || after === undefined;
    recordAudit({
      action: 'config.changed',
      entityType: 'config',
      entityId: key,
      entityLabel: key,
      summary: `${cleared ? 'Cleared' : 'Changed'} setting ${key}`,
      changes,
    });
  } catch {
    // Recording never fails the setting write.
  }
}

// One settings form saving several keys is one user action: the writes inside fn become one entry.
// Writes that happened before fn threw are still recorded.
export async function withConfigAuditGroup<T>(label: string, fn: () => Promise<T>): Promise<T> {
  const group: Group = { label, keys: [], changes: [] };
  try {
    return await groups.run(group, fn);
  } finally {
    if (group.keys.length > 0) {
      recordAudit({
        action: 'config.changed',
        entityType: 'config',
        entityId: group.keys[0],
        entityLabel: label,
        summary: `Changed ${label} settings`,
        changes: group.changes.slice(0, MAX_CHANGES),
      });
    }
  }
}
