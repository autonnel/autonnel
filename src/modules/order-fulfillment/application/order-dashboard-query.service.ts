import type {
  ListHead,
  UnpaidCheckoutReadPort,
  OrderReadPort,
  OrderVisitReadPort,
  OrderEmailReadPort,
  OrderListFilters,
  OrderListPage,
  OrderDetailView,
  OrderListItem,
  OrderVisitView,
  OrderEmailView,
} from "./order-dashboard-read-model";
import type { TagTerm } from "@/lib/tags/filter";
import { dbAll } from "@/lib/db";

const EXPORT_CAP = 10000;
const EXPORT_BATCH = 500;

interface ListEntry {
  head: ListHead;
  unpaid: boolean;
}

export interface OrderDetailBundle {
  order: OrderDetailView;
  emails: OrderEmailView[];
  visits: OrderVisitView[];
  visitsTotal: number;
}

export class OrderDashboardQueryService {
  constructor(
    private readonly orders: OrderReadPort,
    private readonly visits: OrderVisitReadPort,
    private readonly emails: OrderEmailReadPort,
    private readonly tags?: { terms(raw: readonly string[]): Promise<TagTerm[]> },
    private readonly unpaid?: UnpaidCheckoutReadPort,
  ) {}

  async list(filters: OrderListFilters, page: number, limit: number): Promise<OrderListPage> {
    if (this.unpaid && listsUnpaid(filters)) return this.listWithUnpaid(this.unpaid, filters, Math.max(1, page), clampLimit(limit));
    return this.orders.list({ filters: await this.withTagTerms(filters), page: Math.max(1, page), limit: clampLimit(limit) });
  }

  // Yields batches: a Worker has 128 MB, and the full rows of a capped export do not fit.
  async *forExport(filters: OrderListFilters): AsyncGenerator<OrderListItem[]> {
    const unpaid = listsUnpaid(filters) ? this.unpaid : undefined;
    const orderFilters = await this.withTagTerms(filters);
    const [orderHeads, unpaidHeads] = await dbAll([
      () => this.orders.heads(orderFilters, EXPORT_CAP),
      async () => (unpaid ? unpaid.heads(filters, EXPORT_CAP) : []),
    ]);
    const entries = [
      ...orderHeads.map((head) => ({ head, unpaid: false })),
      ...unpaidHeads.map((head) => ({ head, unpaid: true })),
    ]
      .sort((a, b) => b.head.createdAt.getTime() - a.head.createdAt.getTime())
      .slice(0, EXPORT_CAP);
    for (let i = 0; i < entries.length; i += EXPORT_BATCH) {
      yield await this.hydrate(entries.slice(i, i + EXPORT_BATCH), unpaid);
    }
  }

  private async hydrate(entries: ListEntry[], unpaid?: UnpaidCheckoutReadPort): Promise<OrderListItem[]> {
    const idsOf = (isUnpaid: boolean) => entries.filter((e) => e.unpaid === isUnpaid).map((e) => e.head.id);
    const [orders, checkouts] = await dbAll([() => this.orders.byIds(idsOf(false)), async () => unpaid?.byIds(idsOf(true)) ?? []]);
    const orderById = new Map(orders.map((o) => [o.id, o]));
    const checkoutById = new Map(checkouts.map((o) => [o.id, o]));
    return entries.flatMap((e) => (e.unpaid ? checkoutById : orderById).get(e.head.id) ?? []);
  }

  private async listWithUnpaid(unpaid: UnpaidCheckoutReadPort, filters: OrderListFilters, page: number, limit: number): Promise<OrderListPage> {
    const take = page * limit;
    const [orderCount, unpaidCount, orderHeads, unpaidHeads] = await dbAll([
      () => this.orders.count(filters),
      () => unpaid.count(filters),
      () => this.orders.heads(filters, take),
      () => unpaid.heads(filters, take),
    ]);
    const onPage = [
      ...orderHeads.map((head) => ({ head, unpaid: false })),
      ...unpaidHeads.map((head) => ({ head, unpaid: true })),
    ]
      .sort((a, b) => newestFirst(a.head, b.head))
      .slice(take - limit, take);
    const total = orderCount + unpaidCount;
    return {
      items: await this.hydrate(onPage, unpaid),
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  private async withTagTerms(filters: OrderListFilters): Promise<OrderListFilters> {
    if (!filters.tags?.length || !this.tags) return filters;
    return { ...filters, tagTerms: await this.tags.terms(filters.tags) };
  }

  async detail(orderId: string, visitLimit = 50): Promise<OrderDetailBundle | null> {
    const order = await this.orders.detail(orderId);
    if (!order) return null;

    const sessionId = order.attribution?.sessionId;
    const [emails, visitResult] = await Promise.all([
      this.emails.byOrder(order.id),
      sessionId
        ? this.visits.bySession(sessionId, visitLimit)
        : Promise.resolve({ visits: [] as OrderVisitView[], total: 0 }),
    ]);

    return { order, emails, visits: visitResult.visits, visitsTotal: visitResult.total };
  }

  async visitsForOrder(
    orderId: string,
    limit = 100,
  ): Promise<{ visits: OrderVisitView[]; total: number }> {
    const order = await this.orders.detail(orderId);
    const sessionId = order?.attribution?.sessionId;
    if (!sessionId) return { visits: [], total: 0 };
    return this.visits.bySession(sessionId, limit);
  }

  async emailsForOrder(orderId: string): Promise<OrderEmailView[]> {
    const order = await this.orders.detail(orderId);
    if (!order) return [];
    return this.emails.byOrder(order.id);
  }
}

// Unpaid checkouts have no order status and no tags, so either filter leaves only orders.
export function listsUnpaid(filters: OrderListFilters): boolean {
  return !!filters.unpaid && !filters.status?.length && !filters.tags?.length;
}

function newestFirst(a: ListHead, b: ListHead): number {
  return b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1);
}

function clampLimit(limit: number): number {
  if (!Number.isFinite(limit) || limit <= 0) return 30;
  return Math.min(500, Math.floor(limit));
}
