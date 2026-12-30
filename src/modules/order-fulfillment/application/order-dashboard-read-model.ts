import type { Attributes, TagTerm } from "@/lib/tags/filter";

export type OrderStatusKey =
  | "PENDING"
  | "PAID"
  | "SHIPPED"
  | "DELIVERED"
  | "PARTIALLY_REFUNDED"
  | "REFUNDED";

export interface OrderListFilters {
  status?: OrderStatusKey[];
  search?: string;
  dateFrom?: string;
  dateTo?: string;
  // Storefront host the checkout was submitted on (attribution.storefrontHost).
  domain?: string;
  paymentProvider?: string;
  // As typed (value, key:value or key:); tagTerms is the parsed form the read side filters on.
  tags?: string[];
  tagTerms?: TagTerm[];
  // Also list payment attempts that never became an order.
  unpaid?: boolean;
}

export interface OrderListItem {
  id: string;
  orderNumber: string;
  status: string;
  saleRef: string;
  capturedTotalMinor: number;
  currencyCode: string;
  customerEmail: string;
  customerName: string | null;
  trackingNumber: string | null;
  storefrontHost: string | null;
  paymentProvider: string | null;
  tags: string[];
  attributes: Attributes;
  lines: OrderListLine[];
  visitorId?: string | null;
  // From the shipping address; a placeholder on unpaid PayPal Express checkouts.
  countryCode?: string | null;
  createdAt: string;
  // A payment attempt without an order: id is the payment intent and there is no order number.
  unpaid?: true;
}

export interface OrderListLine {
  externalRef: string;
  title: string;
  quantity: number;
}

export interface OrderListPage {
  items: OrderListItem[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface OrderLineView {
  externalRef: string;
  title: string;
  quantity: number;
  unitPriceMinor: number;
  lineTotalMinor: number;
}

export interface OrderRefundView {
  transactionId: string;
  amountMinor: number;
  currencyCode: string;
  status: string;
  reason: string | null;
  createdAt: string;
}

export interface OrderVisitView {
  url: string;
  kind: string;
  occurredAt: string;
}

export interface OrderEmailView {
  id: string;
  templateKey: string;
  recipient: string;
  subject: string | null;
  status: string;
  attemptCount: number;
  lastError: string | null;
  senderHost: string | null;
  createdAt: string;
}

export interface OrderEmailBodyView extends OrderEmailView {
  html: string | null;
  text: string | null;
}

export interface OrderDetailView {
  id: string;
  orderNumber: string;
  status: string;
  saleRef: string;
  capturedTotalMinor: number;
  currencyCode: string;
  customerEmail: string;
  customerName: string | null;
  customerPhone: string | null;
  checkoutLanguage: string | null;
  lines: OrderLineView[];
  trackingCarrier: string | null;
  trackingNumber: string | null;
  trackingUrl: string | null;
  backendOrderRef: string | null;
  note: string | null;
  attribution: {
    firstSeenUrl?: string;
    sessionId?: string;
    visitorId?: string;
    storefrontHost?: string;
  } | null;
  storefrontHost: string | null;
  paymentProvider: string | null;
  tags: string[];
  attributes: Attributes;
  contactChannel: string | null;
  contactNormalized: string | null;
  hashedIdentity: string | null;
  address: Record<string, unknown> | null;
  refunds: OrderRefundView[];
  refundedMinor: number;
  createdAt: string;
  updatedAt: string;
}

export interface ListHead {
  id: string;
  createdAt: Date;
}

// Newest-first ids plus hydration, so two sources can be merged without loading rows off the page.
export interface OrderListSource {
  count(filters: OrderListFilters): Promise<number>;
  heads(filters: OrderListFilters, take: number): Promise<ListHead[]>;
  byIds(ids: string[]): Promise<OrderListItem[]>;
}

export type UnpaidCheckoutReadPort = OrderListSource;

export interface OrderReadPort extends OrderListSource {
  list(input: {
    filters: OrderListFilters;
    page: number;
    limit: number;
  }): Promise<OrderListPage>;
  detail(orderId: string): Promise<OrderDetailView | null>;
}

export interface OrderVisitReadPort {
  bySession(sessionId: string, limit: number): Promise<{ visits: OrderVisitView[]; total: number }>;
}

export interface OrderEmailReadPort {
  // Dispatches linked via idempotencyKey prefix `order:<orderId>:<templateKey>`.
  byOrder(orderId: string): Promise<OrderEmailView[]>;
}

export interface OrderEmailMonitorPage {
  emails: OrderEmailView[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface OrderEmailMonitorReadPort {
  list(input: { page: number; limit: number }): Promise<OrderEmailMonitorPage>;
  body(id: string): Promise<OrderEmailBodyView | null>;
}

export interface OrderTransactionReadPort {
  byParent(parentTransactionId: string): Promise<OrderRefundView[]>;
}

export function addressCountry(address: unknown): string | null {
  const code = (address as { countryCode?: unknown } | null | undefined)?.countryCode;
  return typeof code === "string" && code.trim() ? code.trim().toUpperCase() : null;
}

// Orders created before storefrontHost was recorded fall back to the host of the entry URL.
export function orderStorefrontHost(
  attribution: { storefrontHost?: unknown; firstSeenUrl?: unknown } | null | undefined,
): string | null {
  if (!attribution) return null;
  if (typeof attribution.storefrontHost === "string" && attribution.storefrontHost) {
    return attribution.storefrontHost.toLowerCase();
  }
  if (typeof attribution.firstSeenUrl === "string" && attribution.firstSeenUrl) {
    try {
      return new URL(attribution.firstSeenUrl).hostname.toLowerCase() || null;
    } catch {
      return null;
    }
  }
  return null;
}

export function createdAtRange(filters: OrderListFilters): { gte?: Date; lte?: Date } {
  const range: { gte?: Date; lte?: Date } = {};
  if (filters.dateFrom) {
    const d = new Date(filters.dateFrom);
    if (!Number.isNaN(d.getTime())) range.gte = d;
  }
  if (filters.dateTo) {
    const d = new Date(filters.dateTo);
    if (!Number.isNaN(d.getTime())) {
      d.setUTCHours(23, 59, 59, 999);
      range.lte = d;
    }
  }
  return range;
}

export function normalizeDomainFilter(value: string | null | undefined): string | undefined {
  const host = (value ?? "").trim().toLowerCase();
  return host || undefined;
}
