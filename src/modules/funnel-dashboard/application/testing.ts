import { normalizeTags, TagValidationError } from '@/lib/funnels/tags';
import type { Attributes } from '@/lib/tags/filter';
import type { FunnelTagsPort } from './ports';

// In-memory tags with the default key plus a required single key when asked for.
export function memoryFunnelTags(initial: Record<string, Attributes> = {}, opts: { required?: string } = {}): FunnelTagsPort & { held: Map<string, Attributes> } {
  const held = new Map(Object.entries(initial));
  const apply = (before: Attributes, patch: Attributes) => {
    const after = { ...before };
    for (const [key, raw] of Object.entries(patch)) {
      const values = normalizeTags(raw);
      if (values.length > 0) after[key] = values;
      else delete after[key];
    }
    if (opts.required && !after[opts.required]) throw new TagValidationError(`"${opts.required}" is required`);
    return after;
  };
  return {
    held,
    defaultKey: async () => 'name',
    attributesOf: async (ids) => new Map(ids.map((id) => [id, held.get(id) ?? {}])),
    check: async (next) => void apply({}, next),
    plan: async (id, patch) => ({ before: held.get(id) ?? {}, after: apply(held.get(id) ?? {}, patch) }),
    set: async (id, patch) => {
      held.set(id, apply(held.get(id) ?? {}, patch));
      return held.get(id)!;
    },
    copy: async (from, to) => void held.set(to, held.get(from) ?? {}),
  };
}
