import { z } from 'zod';

// Port of the consumer's contract (SquadROI src/plugins/autonnel/contract.ts, v1). Tests validate
// every page against it so a shape drift fails here before it fails a sync run.
const isoTime = z.iso.datetime({ offset: true });
const minor = z.number().int().refine(Number.isSafeInteger, 'must be a safe integer');
const currency = z.string().regex(/^[A-Z]{3}$/);
const country = z.string().regex(/^[A-Z]{2}$/).nullable();

export const orderSchema = z.object({
  id: z.string().min(1),
  saleRef: z.string(),
  orderNumber: z.string(),
  backendOrderRef: z.string().nullable(),
  status: z.enum(['PENDING', 'PAID', 'PARTIALLY_REFUNDED', 'REFUNDED', 'CANCELLED', 'CANCELED']),
  totalMinor: minor.nonnegative(),
  currency,
  paymentProvider: z.string().nullable(),
  paidAt: isoTime.nullable().optional(),
  refunds: z.array(z.object({ amountMinor: minor.nonnegative(), at: isoTime })),
  attribution: z
    .object({
      campaignId: z.string().optional(),
      adsetId: z.string().optional(),
      adId: z.string().optional(),
      platform: z.string().optional(),
    })
    .nullable(),
  funnelId: z.string().min(1).nullable(),
  country,
  lines: z.array(z.object({ sku: z.string(), quantity: z.number().int() })),
  createdAt: isoTime,
  updatedAt: isoTime,
}).strict();

export const adSpendSchema = z.object({
  platform: z.string().min(1),
  accountId: z.string().min(1),
  accountTimezone: z.string().min(1),
  adId: z.string().min(1),
  adsetId: z.string(),
  campaignId: z.string(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  currency,
  spendMinor: minor.nonnegative(),
  impressions: z.number().int().nonnegative(),
  clicks: z.number().int().nonnegative(),
  syncedAt: isoTime,
}).strict();

export const adObjectSchema = z.object({
  platform: z.string().min(1),
  accountId: z.string().min(1),
  level: z.enum(['campaign', 'adset', 'ad']),
  id: z.string().min(1),
  parentId: z.string().nullable(),
  name: z.string(),
  updatedAt: isoTime,
}).strict();

export const tagValueSchema = z.object({
  kind: z.enum(['campaign', 'funnel']),
  id: z.string().min(1),
  value: z.string().min(1).nullable(),
  conflict: z.boolean(),
}).strict();

export function pageSchema<T extends z.ZodType>(item: T) {
  return z.object({ items: z.array(item), nextCursor: z.string().min(1).nullable() }).strict();
}
