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
  createdAt: string;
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

export interface OrderReadPort {
  list(input: {
    filters: OrderListFilters;
    page: number;
    limit: number;
  }): Promise<OrderListPage>;
  detail(orderId: string): Promise<OrderDetailView | null>;
  forExport(filters: OrderListFilters): Promise<OrderListItem[]>;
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

export function normalizeDomainFilter(value: string | null | undefined): string | undefined {
  const host = (value ?? "").trim().toLowerCase();
  return host || undefined;
}
