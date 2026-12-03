import type { Money } from '../../../shared-kernel/money';
import type { PaymentRequestContext } from './outbound';
import type { SaleRef, CaptureMethod, RefundKind } from '../../domain/value-objects';

export interface PaymentIntentCommandPort {
  create(input: { domainId: string; saleRef: SaleRef; amount: Money; captureMethod: CaptureMethod; provider?: string; checkoutSnapshot?: unknown; context?: PaymentRequestContext; contextFor?: (provider: string) => Promise<PaymentRequestContext> }): Promise<{ intentId: string; provider: string; clientHandle: { provider: string; kind: string; value: string }; providerIntentId: string }>;
}

export interface PaymentRefundPort {
  refund(input: { intentId: string; kind: RefundKind; fixedAmount?: Money; percentage?: number; reason?: string; idempotencyKey: string }): Promise<{ refundTransactionId: string; refundedAmountMinor: number }>;
}

export interface PaymentWebhookPort {
  handle(input: { opaqueEndpointId: string; rawBody: string; headers: Record<string, string> }): Promise<{ accepted: boolean; status: string }>;
}

export interface CapturedIntentView {
  provider: string;
  status: string;
  capturedAmountMinor: number | null;
  currencyCode: string;
  checkoutSnapshot: unknown;
}

export interface PaymentQueryPort {
  getStatus(intentId: string): Promise<{ status: string; capturedAmountMinor?: number; totalRefundedMinor?: number } | null>;
  getStatusBySaleRef(saleRef: string): Promise<{ status: string } | null>;
  getCapturedBySaleRef(saleRef: string): Promise<CapturedIntentView | null>;
}
