import { TagValidationError, canonicalizeTags, normalizeTags } from "@/lib/funnels/tags";

export const MAX_TAGS_PER_ORDER = 20;
export const MAX_BULK_ORDERS = 100;

export interface OrderTagStorePort {
  knownTags(): Promise<string[]>;
  register(tags: readonly string[]): Promise<void>;
  tagsOf(orderIds: readonly string[]): Promise<Array<{ id: string; tags: string[] }>>;
  setTags(orderId: string, tags: readonly string[]): Promise<void>;
}

export type SetOrderTagsResult = { state: "OK"; tags: string[] } | { state: "NOT_FOUND" };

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

export class OrderTagsService {
  constructor(private readonly store: OrderTagStorePort) {}

  list(): Promise<string[]> {
    return this.store.knownTags();
  }

  async canonicalize(tags: readonly string[]): Promise<string[]> {
    if (tags.length === 0) return [];
    return canonicalizeTags(tags, await this.store.knownTags());
  }

  async set(orderId: string, input: unknown): Promise<SetOrderTagsResult> {
    const normalized = normalizeTags(input, ORDER_SUBJECT);
    const [order] = await this.store.tagsOf([orderId]);
    if (!order) return { state: "NOT_FOUND" };
    await this.store.register(normalized);
    const tags = await this.canonicalize(normalized);
    await this.store.setTags(orderId, tags);
    return { state: "OK", tags };
  }

  async preview(orderId: string, input: unknown): Promise<{ state: "OK"; before: string[]; after: string[] } | { state: "NOT_FOUND" }> {
    const normalized = normalizeTags(input, ORDER_SUBJECT);
    const [order] = await this.store.tagsOf([orderId]);
    if (!order) return { state: "NOT_FOUND" };
    return { state: "OK", before: order.tags, after: await this.canonicalize(normalized) };
  }

  async bulk(input: BulkOrderTagsInput): Promise<BulkOrderTagsResult> {
    const ids = [...new Set(Array.isArray(input.orderIds) ? input.orderIds.filter((id) => typeof id === "string") : [])];
    if (ids.length === 0) throw new TagValidationError("orderIds must list at least one order");
    if (ids.length > MAX_BULK_ORDERS) throw new TagValidationError(`At most ${MAX_BULK_ORDERS} orders per call`);
    const toAdd = normalizeTags(input.add ?? [], ORDER_SUBJECT);
    const remove = new Set(normalizeTags(input.remove ?? [], ORDER_SUBJECT).map((t) => t.toLowerCase()));
    if (toAdd.length === 0 && remove.size === 0) throw new TagValidationError("Nothing to add or remove");
    if (toAdd.length > 0) await this.store.register(toAdd);
    const add = await this.canonicalize(toAdd);

    const rows = new Map((await this.store.tagsOf(ids)).map((r) => [r.id, r.tags]));
    const result: BulkOrderTagsResult = { updated: [], skipped: [] };
    for (const id of ids) {
      const current = rows.get(id);
      if (!current) {
        result.skipped.push({ id, reason: "NOT_FOUND" });
        continue;
      }
      const kept = current.filter((t) => !remove.has(t.toLowerCase()));
      const next = [...kept, ...add.filter((t) => !kept.some((k) => k.toLowerCase() === t.toLowerCase()))];
      if (next.length > MAX_TAGS_PER_ORDER) {
        result.skipped.push({ id, reason: "TOO_MANY_TAGS" });
        continue;
      }
      if (next.length !== current.length || next.some((t, i) => t !== current[i])) await this.store.setTags(id, next);
      result.updated.push(id);
    }
    return result;
  }
}
