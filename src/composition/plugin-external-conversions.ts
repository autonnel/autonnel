import { Money } from '../modules/shared-kernel/money';
import type { ConversionTriggerPort } from '../modules/acquisition-ads/application/ports/inbound';
import type { PluginExternalConversionInput, PluginExternalConversionResult } from '../lib/plugins/types';

interface ExternalConversionRow {
  source: string;
  externalId: string;
  eventId: string;
  visitorId: string;
  funnelId: string;
  pageId: string;
  amountMinor: number;
  currencyCode: string;
  occurredAt: Date;
  status: string;
  adsSkipReason?: string | null;
  adsSentAt?: Date | null;
}

export interface ExternalConversionDeps {
  db: {
    externalConversion: {
      createMany(args: { data: ExternalConversionRow[]; skipDuplicates: true }): Promise<{ count: number }>;
      updateMany(args: {
        where: { source: string; externalId: string; adsSentAt?: null };
        data: Partial<ExternalConversionRow>;
      }): Promise<{ count: number }>;
    };
  };
  recordConversion: ConversionTriggerPort['recordConversion'];
}

function validate(input: PluginExternalConversionInput): void {
  for (const key of ['source', 'externalId', 'eventId', 'visitorId', 'funnelId', 'pageId'] as const) {
    if (typeof input[key] !== 'string' || input[key].trim() === '') throw new Error(`external conversion: ${key} is required`);
  }
  if (!Number.isInteger(input.amountMinor) || input.amountMinor < 0) {
    throw new Error('external conversion: amountMinor must be a non-negative integer');
  }
  if (!/^[A-Za-z]{3}$/.test(input.currencyCode)) throw new Error('external conversion: currencyCode must be 3 letters');
  if (Number.isNaN(Date.parse(input.occurredAt))) throw new Error('external conversion: occurredAt must be an ISO date');
  if (!['approved', 'pending', 'rejected'].includes(input.status)) throw new Error('external conversion: invalid status');
}

export async function recordExternalConversion(
  input: PluginExternalConversionInput,
  deps: ExternalConversionDeps,
): Promise<PluginExternalConversionResult> {
  validate(input);
  const currencyCode = input.currencyCode.toUpperCase();
  const { externalConversion } = deps.db;
  const key = { source: input.source, externalId: input.externalId };

  const { count } = await externalConversion.createMany({
    data: [{
      ...key,
      eventId: input.eventId,
      visitorId: input.visitorId,
      funnelId: input.funnelId,
      pageId: input.pageId,
      amountMinor: input.amountMinor,
      currencyCode,
      occurredAt: new Date(input.occurredAt),
      status: input.status,
      adsSkipReason: input.sendToAds ? null : 'disabled',
    }],
    skipDuplicates: true,
  });

  const created = count === 1;
  if (!created) {
    await externalConversion.updateMany({
      where: key,
      data: { status: input.status, amountMinor: input.amountMinor, currencyCode },
    });
  }
  if (!input.sendToAds) return { created, enqueuedPostbacks: 0, adsSkipReason: 'disabled' };
  if (input.status !== 'approved') return { created, enqueuedPostbacks: 0, adsSkipReason: null };

  const claimed = await externalConversion.updateMany({ where: { ...key, adsSentAt: null }, data: { adsSentAt: new Date(), adsSkipReason: null } });
  if (claimed.count === 0) return { created, enqueuedPostbacks: 0, adsSkipReason: null };

  let result: Awaited<ReturnType<ExternalConversionDeps['recordConversion']>>;
  try {
    result = await deps.recordConversion({
      trigger: 'Purchase',
      sessionId: input.visitorId,
      saleId: input.externalId,
      funnelId: input.funnelId,
      eventTimeMs: Date.parse(input.occurredAt),
      value: Money.of(input.amountMinor, currencyCode),
      consentLevel: 'UNKNOWN',
      eventIdOverride: input.eventId,
      requireFunnelBinding: true,
    });
  } catch (error) {
    await externalConversion.updateMany({ where: key, data: { adsSentAt: null } });
    throw error;
  }
  const adsSkipReason = result.skipReason ?? null;
  if (adsSkipReason) await externalConversion.updateMany({ where: key, data: { adsSkipReason } });
  return { created, enqueuedPostbacks: result.enqueuedPostbacks, adsSkipReason };
}
