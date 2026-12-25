import { TagValidationError, normalizeTags } from "@/lib/funnels/tags";
import { parseTagTerms, type Attributes, type TagKeyInfo, type TagOptionGroup, type TagTerm } from "@/lib/tags/filter";

export const MAX_TAGS_PER_ORDER = 20;
export const MAX_BULK_ORDERS = 100;

export interface OrderTagPort {
  existing(orderIds: readonly string[]): Promise<Set<string>>;
  keys(): Promise<TagKeyInfo[]>;
  defaultKey(): Promise<string>;
  optionGroups(): Promise<TagOptionGroup[]>;
  attributesOf(orderIds: readonly string[]): Promise<Map<string, Attributes>>;
  plan(orderId: string, patch: Attributes): Promise<{ before: Attributes; after: Attributes }>;
  set(orderId: string, patch: Attributes): Promise<Attributes>;
  change(orderIds: readonly string[], key: string, patch: { add: string[]; remove: string[] }): Promise<void>;
}

export type SetOrderTagsResult = { state: "OK"; tags: string[]; attributes: Attributes } | { state: "NOT_FOUND" };

export interface BulkOrderTagsInput {
  orderIds: string[];
  add?: string[];
  remove?: string[];
}

export interface BulkOrderTagsResult {
  updated: string[];
  skipped: Array<{ id: string; reason: "TOO_MANY_TAGS" | "NOT_FOUND" }>;
}

const ORDER_SUBJECT = { max: MAX_TAGS_PER_ORDER, subject: "An order" };

// `tags` here always means the values of the default key.
export class OrderTagsService {
  constructor(private readonly tags: OrderTagPort) {}

  groups(): Promise<TagOptionGroup[]> {
    return this.tags.optionGroups();
  }

  keys(): Promise<TagKeyInfo[]> {
    return this.tags.keys();
  }

  async list(): Promise<string[]> {
    const [key, groups] = await Promise.all([this.tags.defaultKey(), this.tags.optionGroups()]);
    return groups.find((g) => g.key === key)?.options.map((o) => o.value) ?? [];
  }

  async terms(raw: readonly string[]): Promise<TagTerm[]> {
    return parseTagTerms(raw, await this.tags.keys());
  }

  async set(orderId: string, input: unknown): Promise<SetOrderTagsResult> {
    return this.setAttributes(orderId, { [await this.tags.defaultKey()]: normalizeTags(input, ORDER_SUBJECT) });
  }

  async setAttributes(orderId: string, patch: Attributes): Promise<SetOrderTagsResult> {
    if (!(await this.tags.existing([orderId])).has(orderId)) return { state: "NOT_FOUND" };
    const [key, attributes] = [await this.tags.defaultKey(), await this.tags.set(orderId, patch)];
    return { state: "OK", tags: attributes[key] ?? [], attributes };
  }

  async preview(orderId: string, input: unknown): Promise<{ state: "OK"; before: string[]; after: string[] } | { state: "NOT_FOUND" }> {
    const tags = normalizeTags(input, ORDER_SUBJECT);
    const key = await this.tags.defaultKey();
    const out = await this.previewAttributes(orderId, { [key]: tags });
    return out.state === "OK" ? { state: "OK", before: out.before[key] ?? [], after: out.after[key] ?? [] } : out;
  }

  async previewAttributes(orderId: string, patch: Attributes): Promise<{ state: "OK"; before: Attributes; after: Attributes } | { state: "NOT_FOUND" }> {
    if (!(await this.tags.existing([orderId])).has(orderId)) return { state: "NOT_FOUND" };
    const { before, after } = await this.tags.plan(orderId, patch);
    return { state: "OK", before, after };
  }

  async bulk(input: BulkOrderTagsInput): Promise<BulkOrderTagsResult> {
    const ids = [...new Set(Array.isArray(input.orderIds) ? input.orderIds.filter((id) => typeof id === "string") : [])];
    if (ids.length === 0) throw new TagValidationError("orderIds must list at least one order");
    if (ids.length > MAX_BULK_ORDERS) throw new TagValidationError(`At most ${MAX_BULK_ORDERS} orders per call`);
    const add = normalizeTags(input.add ?? [], ORDER_SUBJECT);
    const remove = new Set(normalizeTags(input.remove ?? [], ORDER_SUBJECT).map((t) => t.toLowerCase()));
    if (add.length === 0 && remove.size === 0) throw new TagValidationError("Nothing to add or remove");

    const [keys, existing, held] = await Promise.all([this.tags.keys(), this.tags.existing(ids), this.tags.attributesOf(ids)]);
    const { name: key, multi } = keys.find((k) => k.isDefault)!;
    const changed: string[] = [];
    const result: BulkOrderTagsResult = { updated: [], skipped: [] };
    for (const id of ids) {
      if (!existing.has(id)) {
        result.skipped.push({ id, reason: "NOT_FOUND" });
        continue;
      }
      const attributes = held.get(id) ?? {};
      const current = attributes[key] ?? [];
      const kept = current.filter((t) => !remove.has(t.toLowerCase()));
      const next = [...kept, ...add.filter((t) => !kept.some((k) => k.toLowerCase() === t.toLowerCase()))];
      const others = Object.values(attributes).flat().length - current.length;
      if (next.length + others > MAX_TAGS_PER_ORDER && next.length > current.length) {
        result.skipped.push({ id, reason: "TOO_MANY_TAGS" });
        continue;
      }
      if (!multi && next.length > 1) throw new TagValidationError(`"${key}" takes one value`);
      if (next.length !== current.length || next.some((t, i) => t !== current[i])) changed.push(id);
      result.updated.push(id);
    }
    if (changed.length > 0) await this.tags.change(changed, key, { add, remove: [...remove] });
    return result;
  }
}
