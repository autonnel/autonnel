import type {
  ListHead,
  OrderReadPort,
  OrderListFilters,
  OrderListItem,
  OrderListLine,
  OrderListPage,
  OrderDetailView,
  OrderLineView,
  OrderRefundView,
} from "../../application/order-dashboard-read-model";
import { addressCountry, createdAtRange, orderStorefrontHost, normalizeDomainFilter } from "../../application/order-dashboard-read-model";
import type { OrderRow } from "./order-mapper";
import { dbAll } from "@/lib/db";
import { groupTagTerms, type Attributes, type TagTerm } from "@/lib/tags/filter";

// tenantId is auto-injected by the Prisma extension; where-clauses here are tenant-implicit.
interface OrderDelegate {
  findMany(args: unknown): Promise<OrderRow[]>;
  findUnique(args: { where: { id: string }; include?: unknown }): Promise<OrderRow | null>;
  count(args: unknown): Promise<number>;
}
interface PrismaLike {
  order: OrderDelegate;
}

interface LineJson {
  externalRef: string;
  title: string;
  quantity: number;
  unitPriceMinor: number;
  lineTotalMinor: number;
}
interface RefundJson {
  transactionId: string;
  amountMinor: number;
}

const WITH_TAGS = {
  tagAssignments: {
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { value: { select: { value: true } }, key: { select: { name: true, isDefault: true, position: true } } },
  },
};

interface TagAssignmentJson {
  value: { value: string };
  key: { name: string; isDefault: boolean; position: number };
}

export class PrismaOrderReadAdapter implements OrderReadPort {
  constructor(private readonly db: PrismaLike) {}

  async list(input: {
    filters: OrderListFilters;
    page: number;
    limit: number;
  }): Promise<OrderListPage> {
    const where = buildOrderListWhere(input.filters);
    const [total, rows] = await dbAll([
      () => this.db.order.count({ where }),
      () =>
        this.db.order.findMany({
          where,
          include: WITH_TAGS,
          orderBy: { createdAt: "desc" },
          skip: (input.page - 1) * input.limit,
          take: input.limit,
        }),
    ]);
    return {
      items: rows.map(toListItem),
      total,
      page: input.page,
      limit: input.limit,
      totalPages: Math.max(1, Math.ceil(total / input.limit)),
    };
  }

  async count(filters: OrderListFilters): Promise<number> {
    return this.db.order.count({ where: buildOrderListWhere(filters) });
  }

  async heads(filters: OrderListFilters, take: number): Promise<ListHead[]> {
    const rows = await this.db.order.findMany({
      where: buildOrderListWhere(filters),
      select: { id: true, createdAt: true },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take,
    });
    return rows as unknown as ListHead[];
  }

  async byIds(ids: string[]): Promise<OrderListItem[]> {
    if (ids.length === 0) return [];
    return (await this.db.order.findMany({ where: { id: { in: ids } }, include: WITH_TAGS })).map(toListItem);
  }

  async detail(orderId: string): Promise<OrderDetailView | null> {
    const row = await this.db.order.findUnique({ where: { id: orderId }, include: WITH_TAGS });
    return row ? toDetail(row) : null;
  }
}

export function buildOrderListWhere(filters: OrderListFilters): Record<string, unknown> {
  const where: Record<string, unknown> = {};
  if (filters.status && filters.status.length > 0) where.status = { in: filters.status };
  if (filters.search) {
    where.OR = [
      { orderNumber: { contains: filters.search, mode: "insensitive" } },
      { customerEmail: { contains: filters.search, mode: "insensitive" } },
      { attribution: { path: ["visitorId"], equals: filters.search } },
    ];
  }
  const createdAt = createdAtRange(filters);
  if (Object.keys(createdAt).length > 0) where.createdAt = createdAt;
  const domain = normalizeDomainFilter(filters.domain);
  if (domain) where.attribution = { path: ["storefrontHost"], equals: domain };
  if (filters.paymentProvider) {
    // Core intents store lowercase slugs, plugin registrations uppercase keys; IN keeps the index usable.
    const value = filters.paymentProvider;
    where.paymentProvider = { in: [...new Set([value, value.toLowerCase(), value.toUpperCase()])] };
  }
  if (filters.tagTerms?.length) where.AND = tagConditions(filters.tagTerms);
  return where;
}

const foldTag = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();

// One condition per key; a key with both values and "not set" accepts either.
function tagConditions(terms: readonly TagTerm[]): Record<string, unknown>[] {
  return [...groupTagTerms(terms)].map(([name, wanted]) => {
    const key = name === null ? {} : { key: { normalized: foldTag(name) } };
    const values = wanted.filter((v): v is string => v !== null).map(foldTag);
    const options = [
      ...(values.length > 0 ? [{ tagAssignments: { some: { ...key, value: { normalized: { in: values } } } } }] : []),
      ...(wanted.includes(null) ? [{ tagAssignments: { none: key } }] : []),
    ];
    return options.length === 1 ? options[0] : { OR: options };
  });
}

function rowTags(row: OrderRow): { tags: string[]; attributes: Attributes } {
  const held = [...((row as { tagAssignments?: TagAssignmentJson[] }).tagAssignments ?? [])].sort((a, b) => a.key.position - b.key.position);
  const attributes: Attributes = {};
  const tags: string[] = [];
  for (const { key, value } of held) {
    (attributes[key.name] ??= []).push(value.value);
    if (key.isDefault) tags.push(value.value);
  }
  return { tags, attributes };
}

function toListItem(row: OrderRow & { createdAt?: Date | string }): OrderListItem {
  return {
    id: row.id,
    orderNumber: row.orderNumber,
    status: row.status,
    saleRef: row.saleRef,
    capturedTotalMinor: row.capturedTotal,
    currencyCode: row.currencyCode,
    customerEmail: row.customerEmail,
    customerName: row.customerName ?? null,
    trackingNumber: row.trackingNumber ?? null,
    storefrontHost: orderStorefrontHost(row.attribution as Record<string, unknown> | null),
    paymentProvider: row.paymentProvider ?? null,
    ...rowTags(row),
    lines: rowLines(row),
    visitorId: (row.attribution as { visitorId?: string | null } | null)?.visitorId || null,
    countryCode: addressCountry(row.address),
    createdAt: toIso(row.createdAt),
  };
}

function rowLines(row: OrderRow): OrderListLine[] {
  const lines = row.lines as LineJson[] | null;
  if (!Array.isArray(lines)) return [];
  return lines.map((l) => ({ externalRef: l.externalRef ?? "", title: l.title ?? "", quantity: l.quantity ?? 1 }));
}

function toDetail(
  row: OrderRow & { createdAt?: Date | string; updatedAt?: Date | string },
): OrderDetailView {
  const lines = (row.lines as LineJson[] | null) ?? [];
  const refunds = (row.refunds as RefundJson[] | null) ?? [];
  const refundViews: OrderRefundView[] = refunds.map((r) => ({
    transactionId: r.transactionId,
    amountMinor: r.amountMinor,
    currencyCode: row.currencyCode,
    status: "COMPLETED",
    reason: null,
    createdAt: toIso(row.createdAt),
  }));
  const refundedMinor = refunds.reduce((acc, r) => acc + (r.amountMinor ?? 0), 0);
  return {
    id: row.id,
    orderNumber: row.orderNumber,
    status: row.status,
    saleRef: row.saleRef,
    capturedTotalMinor: row.capturedTotal,
    currencyCode: row.currencyCode,
    customerEmail: row.customerEmail,
    customerName: row.customerName ?? null,
    customerPhone: row.customerPhone ?? null,
    checkoutLanguage: row.checkoutLanguage ?? null,
    lines: lines.map<OrderLineView>((l) => ({
      externalRef: l.externalRef,
      title: l.title,
      quantity: l.quantity,
      unitPriceMinor: l.unitPriceMinor,
      lineTotalMinor: l.lineTotalMinor,
    })),
    trackingCarrier: row.trackingCarrier ?? null,
    trackingNumber: row.trackingNumber ?? null,
    trackingUrl: row.trackingUrl ?? null,
    backendOrderRef: row.backendOrderRef ?? null,
    note: row.note ?? null,
    attribution: (row.attribution as OrderDetailView["attribution"]) ?? null,
    storefrontHost: orderStorefrontHost(row.attribution as Record<string, unknown> | null),
    paymentProvider: row.paymentProvider ?? null,
    ...rowTags(row),
    contactChannel: row.contactChannel ?? null,
    contactNormalized: row.contactNormalized ?? null,
    hashedIdentity: row.hashedIdentity ?? null,
    address: (row.address as Record<string, unknown> | null) ?? null,
    refunds: refundViews,
    refundedMinor,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

function toIso(value: Date | string | undefined): string {
  if (!value) return new Date(0).toISOString();
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}
