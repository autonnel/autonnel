import type { MetaEventData } from '../../domain/value-objects/meta-event-data';
import { Money } from '@/modules/shared-kernel/money';
import type { ConversionTriggerPort } from '@/modules/acquisition-ads/application/ports/inbound';

export interface PaymentCapturedEvent {
  saleRef: string;
  sessionId: string;
  funnelId: string;
  capturedTotal: { amountMinor: number; currencyCode: string };
  capturedAtMs: number;
  sourceUrl?: string;
  contactHandle?: { emailSha256?: string; phoneSha256?: string };
  consentLevel?: 'GRANTED' | 'DENIED' | 'UNKNOWN';
  meta?: MetaEventData;
  metaConsent?: 'GRANTED' | 'DENIED';
}

export async function handlePaymentCaptured(
  event: PaymentCapturedEvent,
  trigger: ConversionTriggerPort,
): Promise<{ enqueuedPostbacks: number }> {
  return trigger.recordConversion({
    trigger: 'Purchase',
    sessionId: event.sessionId,
    saleId: event.saleRef,
    funnelId: event.funnelId,
    eventTimeMs: event.capturedAtMs,
    value: Money.of(event.capturedTotal.amountMinor, event.capturedTotal.currencyCode),
    sourceUrl: event.sourceUrl,
    consentLevel: event.consentLevel ?? 'UNKNOWN',
    contactHandle: event.contactHandle,
    meta: event.meta,
    metaConsent: event.metaConsent,
  });
}
