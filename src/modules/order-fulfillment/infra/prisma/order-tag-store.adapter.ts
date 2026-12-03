import type { OrderTagStorePort } from "../../application/order-tags.service";

// tenantId is injected by the tenant Prisma extension.
interface PrismaLike {
  order: {
    findMany(args: unknown): Promise<Array<{ id: string; tags: string[] }>>;
    findFirst(args: unknown): Promise<{ updatedAt: Date } | null>;
    updateMany(args: unknown): Promise<{ count: number }>;
  };
  orderTag: {
    findMany(args: unknown): Promise<Array<{ tag: string }>>;
    createMany(args: unknown): Promise<{ count: number }>;
  };
}

export class PrismaOrderTagStoreAdapter implements OrderTagStorePort {
  constructor(private readonly db: PrismaLike) {}

  async knownTags(): Promise<string[]> {
    const rows = await this.db.orderTag.findMany({ select: { tag: true } });
    return rows.map((r) => r.tag).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
  }

  async register(tags: readonly string[]): Promise<void> {
    if (tags.length === 0) return;
    await this.db.orderTag.createMany({
      data: tags.map((tag) => ({ tag, key: tag.toLowerCase() })),
      skipDuplicates: true,
    });
  }

  async tagsOf(orderIds: readonly string[]): Promise<Array<{ id: string; tags: string[] }>> {
    if (orderIds.length === 0) return [];
    return this.db.order.findMany({ where: { id: { in: [...orderIds] } }, select: { id: true, tags: true } });
  }

  // updatedAt is written back unchanged: the activity feed, sync_orders and (updatedAt, id) cursors
  // read it as "the order changed", and a tag edit is not an order change.
  async setTags(orderId: string, tags: readonly string[]): Promise<void> {
    const row = await this.db.order.findFirst({ where: { id: orderId }, select: { updatedAt: true } });
    if (!row) return;
    await this.db.order.updateMany({ where: { id: orderId }, data: { tags: [...tags], updatedAt: row.updatedAt } });
  }
}
