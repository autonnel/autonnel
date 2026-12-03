import type { VisibleFunnels } from '@/lib/plugins/types';

export const MAX_TAG_LENGTH = 32;
export const MAX_TAGS_PER_FUNNEL = 20;

export class TagValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TagValidationError';
  }
}

type Tagged = ReadonlyArray<{ id: string; tags: readonly string[] }>;

function cleanTags(input: Iterable<string>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of input) {
    const tag = String(raw ?? '').trim().replace(/\s+/g, ' ');
    const key = tag.toLowerCase();
    if (!tag || seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
  }
  return out;
}

export function normalizeTags(
  input: unknown,
  { max = MAX_TAGS_PER_FUNNEL, subject = 'A funnel' }: { max?: number; subject?: string } = {},
): string[] {
  if (!Array.isArray(input) || !input.every((t) => typeof t === 'string')) {
    throw new TagValidationError('tags must be a list of strings');
  }
  const tags = cleanTags(input);
  if (tags.some((t) => t.includes(','))) throw new TagValidationError('Tags cannot contain commas');
  const long = tags.find((t) => t.length > MAX_TAG_LENGTH);
  if (long) throw new TagValidationError(`Tag "${long}" is longer than ${MAX_TAG_LENGTH} characters`);
  if (tags.length > max) throw new TagValidationError(`${subject} can have at most ${max} tags`);
  return tags;
}

export function canonicalizeTags(tags: readonly string[], known: readonly string[]): string[] {
  const byKey = new Map(known.map((t) => [t.toLowerCase(), t]));
  return cleanTags(tags.map((t) => byKey.get(t.trim().replace(/\s+/g, ' ').toLowerCase()) ?? t));
}

export function countTags(funnels: ReadonlyArray<{ tags: readonly string[] }>): Array<{ tag: string; count: number }> {
  const byKey = new Map<string, { tag: string; count: number }>();
  for (const funnel of funnels) {
    for (const key of new Set(funnel.tags.map((t) => t.toLowerCase()))) {
      const entry = byKey.get(key) ?? { tag: funnel.tags.find((t) => t.toLowerCase() === key)!, count: 0 };
      entry.count += 1;
      byKey.set(key, entry);
    }
  }
  return [...byKey.values()].sort((a, b) => a.tag.localeCompare(b.tag, undefined, { sensitivity: 'base' }));
}

export function parseTagsParam(value: string | null | undefined): string[] {
  return value ? cleanTags(value.split(',')) : [];
}

export function funnelIdsWithAnyTag(funnels: Tagged, tags: readonly string[]): Set<string> {
  const wanted = new Set(tags.map((t) => t.toLowerCase()));
  return new Set(funnels.filter((f) => f.tags.some((t) => wanted.has(t.toLowerCase()))).map((f) => f.id));
}

export function narrowScopeByTags(scope: VisibleFunnels, funnels: Tagged, tags: readonly string[]): VisibleFunnels {
  if (tags.length === 0) return scope;
  const tagged = funnelIdsWithAnyTag(funnels, tags);
  const allowed = scope.all ? null : new Set(scope.funnelIds);
  return { all: false, funnelIds: [...tagged].filter((id) => allowed === null || allowed.has(id)) };
}
