import type {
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
  ) {}

  async list(filters: OrderListFilters, page: number, limit: number): Promise<OrderListPage> {
    return this.orders.list({ filters: await this.withTagTerms(filters), page: Math.max(1, page), limit: clampLimit(limit) });
  }

  async forExport(filters: OrderListFilters): Promise<OrderListItem[]> {
    return this.orders.forExport(await this.withTagTerms(filters));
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

function clampLimit(limit: number): number {
  if (!Number.isFinite(limit) || limit <= 0) return 30;
  return Math.min(500, Math.floor(limit));
}
