import type { VisibleFunnels } from '@/lib/plugins/types';

export type CoreTagEntity = 'funnel' | 'order' | 'ad_account';
// Registered by a plugin through `taggables`.
export type PluginTagType = `plugin:${string}`;
export type TagEntity = CoreTagEntity | PluginTagType;

export interface TagTypeInfo {
  id: TagEntity;
  label: string;
  plural: string;
  requirable: boolean;
}

// requirable: people create these by hand, so a save can be refused for a missing value.
export const TAG_ENTITY_INFO: Record<CoreTagEntity, { label: string; plural: string; requirable: boolean }> = {
  funnel: { label: 'Funnels', plural: 'funnels', requirable: true },
  order: { label: 'Orders', plural: 'orders', requirable: false },
  ad_account: { label: 'Ad accounts', plural: 'ad accounts', requirable: false },
};

export interface TagKeyInfo {
  id: string;
  name: string;
  multi: boolean;
  requiredOn: TagEntity[];
  isDefault: boolean;
  appliesTo: TagEntity[];
  restricted?: boolean;
}

// Key name -> values.
export type Attributes = Record<string, string[]>;

// key null: the value under any key. value null: the key is not set.
export interface TagTerm {
  key: string | null;
  value: string | null;
}

export interface TagOptionGroup {
  key: string;
  single: boolean;
  restricted?: boolean;
  options: Array<{ value: string; count?: number }>;
  unset?: number;
}

const fold = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase();

export function parseTagTerms(raw: readonly string[], keys: readonly TagKeyInfo[]): TagTerm[] {
  const byName = new Map(keys.map((k) => [fold(k.name), k.name]));
  return raw.flatMap((item): TagTerm[] => {
    const text = item.trim();
    if (!text) return [];
    const colon = text.indexOf(':');
    const key = colon > 0 ? byName.get(fold(text.slice(0, colon))) : undefined;
    if (key === undefined) return [{ key: null, value: text }];
    return [{ key, value: text.slice(colon + 1).trim() || null }];
  });
}

// Terms of one key are alternatives; different keys must all match. Bare values form their own group.
export function groupTagTerms(terms: readonly TagTerm[]): Map<string | null, Array<string | null>> {
  const groups = new Map<string | null, Array<string | null>>();
  for (const { key, value } of terms) groups.set(key, [...(groups.get(key) ?? []), value]);
  return groups;
}

export function matchesTagTerms(attributes: Attributes, terms: readonly TagTerm[]): boolean {
  for (const [key, wanted] of groupTagTerms(terms)) {
    const held = new Set((key === null ? Object.values(attributes).flat() : attributes[key] ?? []).map(fold));
    if (!wanted.some((value) => (value === null ? held.size === 0 : held.has(fold(value))))) return false;
  }
  return true;
}

export function narrowScopeByAttributes(
  scope: VisibleFunnels,
  funnels: ReadonlyArray<{ id: string; attributes: Attributes }>,
  terms: readonly TagTerm[],
): VisibleFunnels {
  if (terms.length === 0) return scope;
  const allowed = scope.all ? null : new Set(scope.funnelIds);
  return {
    all: false,
    funnelIds: funnels.filter((f) => (allowed === null || allowed.has(f.id)) && matchesTagTerms(f.attributes, terms)).map((f) => f.id),
  };
}

export function tagOptionGroups(objects: ReadonlyArray<{ attributes: Attributes }>, keys: readonly TagKeyInfo[]): TagOptionGroup[] {
  return keys.map((key) => {
    const counts = new Map<string, { value: string; count: number }>();
    let unset = 0;
    for (const { attributes } of objects) {
      const values = new Map((attributes[key.name] ?? []).map((v) => [fold(v), v]));
      if (values.size === 0) unset += 1;
      for (const [folded, value] of values) {
        const entry = counts.get(folded) ?? { value, count: 0 };
        entry.count += 1;
        counts.set(folded, entry);
      }
    }
    const options = [...counts.values()].sort((a, b) => a.value.localeCompare(b.value, undefined, { sensitivity: 'base' }));
    return { key: key.name, single: !key.multi, options, ...(key.multi ? {} : { unset }) };
  });
}

// A patch from before to after: only the keys that differ, [] for a cleared one.
export function changedAttributes(before: Attributes, after: Attributes): Attributes {
  const out: Attributes = {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const next = after[key] ?? [];
    if ((before[key] ?? []).join(',') !== next.join(',')) out[key] = next;
  }
  return out;
}

export function tagChips(attributes: Attributes, defaultKey: string | undefined): string[] {
  return Object.entries(attributes).flatMap(([key, values]) => values.map((v) => (key === defaultKey ? v : `${key}: ${v}`)));
}
