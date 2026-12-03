import type { Order } from "../domain/order";
import type { FulfillmentStatus } from "../domain/fulfillment-status";
import type { TrackingInfo } from "../domain/tracking-info";
import type { OrderDomainEvent } from "../domain/events";
import type { SaleRef } from "../domain/value-objects";

export interface OrderCursor {
  updatedAt: Date;
  id: string;
}

export interface PaidOrdersPage {
  orders: Order[];
  nextCursor: OrderCursor | null;
}

export interface OrderRepositoryPort {
  findBySaleRef(saleRef: SaleRef): Promise<Order | null>;
  findById(orderId: string): Promise<Order | null>;
  /**
   * `createdBefore` bounds the sweep to orders young enough to still plausibly advance. Without it
   * an order the backend will never resolve (deleted upstream, or a ref left behind by a previous
   * provider) is re-polled on every tick forever, costing one upstream API call each time.
   */
  findPaidWithBackendRef(limit: number, after?: OrderCursor, createdAfter?: Date): Promise<PaidOrdersPage>;
  save(order: Order): Promise<void>;
  // Narrow conditional write: sets the number only while it is still unset, touching no other field.
  recordBackendOrderNumber(orderId: string, backendOrderNumber: string): Promise<void>;
}

export interface BackendFulfillmentResult {
  status: FulfillmentStatus;
  tracking: TrackingInfo | undefined;
}

export interface BackendFulfillmentReaderPort {
  readFulfillment(backendOrderRef: string): Promise<BackendFulfillmentResult>;
  readOrderNumber?(backendOrderRef: string): Promise<string | null>;
}

export type LifecycleTemplateKey =
  | "order.receipt"
  | "order.shipped"
  | "order.delivered"
  | "order.refunded";

export interface SendNotificationInput {
  channel: "EMAIL";
  templateKey: LifecycleTemplateKey;
  recipient: string;
  mergeVariables: Record<string, unknown>;
  idempotencyKey: string;
  locale?: string;
  senderHost?: string | null;
}

export interface MessagingPort {
  send(input: SendNotificationInput): Promise<void>;
}

export interface BrandingInfo {
  storeName: string;
  storeUrl: string;
  storeEmail: string;
  storeLogo: string;
  timeZone: string;
}

export interface BrandingInfoPort {
  load(host?: string | null): Promise<BrandingInfo>;
}

export interface JobSchedulerPort {
  register(kind: string, handler: () => Promise<void>): void;
}

export interface DomainEventPublisherPort {
  publishAll(events: OrderDomainEvent[]): Promise<void>;
}

export interface OrderView {
  id: string;
  orderNumber: string;
  saleRef: SaleRef;
  state: string;
  capturedTotalMinor: number;
  currencyCode: string;
  trackingNumber?: string;
  customerEmail: string;
}

export interface OrderQueryPort {
  list(input: { limit: number; offset: number }): Promise<OrderView[]>;
  get(orderId: string): Promise<OrderView | null>;
}

export interface OrderDashboardPort {
  resync(orderId: string): Promise<{ changed: boolean; state: string }>;
  markDelivered(orderId: string): Promise<{ changed: boolean; state: string }>;
}

export interface FulfillmentCronPort {
  sweep(): Promise<{ scanned: number; advanced: number }>;
}
