import type { ListHead, OrderListFilters, OrderListItem, UnpaidCheckoutReadPort } from "../../application/order-dashboard-read-model";
import { addressCountry, createdAtRange, normalizeDomainFilter } from "../../application/order-dashboard-read-model";
import type { CheckoutSnapshot } from "@/modules/storefront-checkout/application/checkout-snapshot";
import { DEFERRED_CONTACT_EMAIL, isDeferredContactNormalized } from "@/modules/storefront-checkout/domain/value-objects/deferred-contact";

export interface RawDb {
  $queryRawUnsafe<T>(sql: string, ...params: unknown[]): Promise<T>;
}

export interface UnpaidIntentRow {
  id: string;
  saleRef: string;
  status: string;
  provider: string;
  amountMinor: number;
  currencyCode: string;
  checkoutSnapshot: Partial<CheckoutSnapshot> | null;
  createdAt: Date;
}

// CAPTURED is left out: that buyer paid and the order is about to be created.
const STATUS_LABELS: Record<string, string> = {
  REQUIRES_PAYMENT: "UNPAID",
  PROCESSING: "PROCESSING",
  AUTHORIZED: "PROCESSING",
  FAILED: "FAILED",
  CANCELED: "CANCELED",
};

export class PrismaUnpaidCheckoutReadAdapter implements UnpaidCheckoutReadPort {
  constructor(private readonly db: RawDb, private readonly tenantId: () => string) {}

  async count(filters: OrderListFilters): Promise<number> {
    const { where, params } = buildUnpaidWhere(this.tenantId(), filters);
    const [row] = await this.db.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM payment_intents pi WHERE ${where}`, ...params);
    return row?.n ?? 0;
  }

  async heads(filters: OrderListFilters, take: number): Promise<ListHead[]> {
    const { where, params } = buildUnpaidWhere(this.tenantId(), filters);
    return this.db.$queryRawUnsafe<ListHead[]>(
      `SELECT pi.id, pi."createdAt" FROM payment_intents pi WHERE ${where}
       ORDER BY pi."createdAt" DESC, pi.id DESC LIMIT ${Math.floor(take)}`,
      ...params,
    );
  }

  async byIds(ids: string[]): Promise<OrderListItem[]> {
    if (ids.length === 0) return [];
    const rows = await this.db.$queryRawUnsafe<UnpaidIntentRow[]>(
      `SELECT id, "saleRef", status, provider, "amountMinor", "currencyCode", "checkoutSnapshot", "createdAt"
       FROM payment_intents WHERE "tenantId" = $1 AND id = ANY($2::text[])`,
      this.tenantId(),
      ids,
    );
    return rows.map(toUnpaidItem);
  }
}

export function buildUnpaidWhere(tenantId: string, filters: OrderListFilters): { where: string; params: unknown[] } {
  const params: unknown[] = [tenantId];
  const bind = (value: unknown) => `$${params.push(value)}`;
  const parts = [
    `pi."tenantId" = $1`,
    `pi.status IN (${Object.keys(STATUS_LABELS).map((s) => `'${s}'`).join(", ")})`,
    `NOT EXISTS (SELECT 1 FROM orders o WHERE o."tenantId" = pi."tenantId" AND o."saleRef" = pi."saleRef")`,
  ];
  if (filters.search) {
    const term = bind(`%${filters.search.replace(/[\\%_]/g, "\\$&")}%`);
    const contact = `pi."checkoutSnapshot"->'buyer'->>'normalized'`;
    parts.push(`(pi."saleRef" ILIKE ${term} OR pi."checkoutSnapshot"->>'visitorId' = ${bind(filters.search)} OR (${contact} ILIKE ${term} AND ${contact} <> ${bind(DEFERRED_CONTACT_EMAIL)}))`);
  }
  // Columns are UTC timestamps without a zone, so the bound is converted explicitly.
  const { gte, lte } = createdAtRange(filters);
  const utc = (d: Date) => `(${bind(d.toISOString())}::text::timestamptz AT TIME ZONE 'UTC')`;
  if (gte) parts.push(`pi."createdAt" >= ${utc(gte)}`);
  if (lte) parts.push(`pi."createdAt" <= ${utc(lte)}`);
  const domain = normalizeDomainFilter(filters.domain);
  if (domain) parts.push(`lower(pi."checkoutSnapshot"->>'host') = ${bind(domain)}`);
  if (filters.paymentProvider) parts.push(`upper(pi.provider) = ${bind(filters.paymentProvider.toUpperCase())}`);
  return { where: parts.join(" AND "), params };
}

export function toUnpaidItem(row: UnpaidIntentRow): OrderListItem {
  const { buyer, lines, host, visitorId } = row.checkoutSnapshot ?? {};
  const contact = buyer?.normalized ?? "";
  return {
    id: row.id,
    orderNumber: "",
    status: STATUS_LABELS[row.status] ?? row.status,
    saleRef: row.saleRef,
    capturedTotalMinor: row.amountMinor,
    currencyCode: row.currencyCode,
    customerEmail: isDeferredContactNormalized(contact) ? "" : contact,
    customerName: buyer?.fullName || null,
    trackingNumber: null,
    storefrontHost: host?.toLowerCase() || null,
    paymentProvider: row.provider,
    tags: [],
    attributes: {},
    lines: (Array.isArray(lines) ? lines : []).map((l) => ({ externalRef: l.variantExternalId ?? "", title: l.title ?? "", quantity: l.quantity ?? 1 })),
    visitorId: visitorId || null,
    countryCode: addressCountry(buyer?.address),
    createdAt: new Date(row.createdAt).toISOString(),
    unpaid: true,
  };
}
