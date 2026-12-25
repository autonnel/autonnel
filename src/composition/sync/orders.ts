import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { decodeCursor, encodeCursor } from './cursor';
import { clampLimit, watermark, type SyncPage, type SyncPageArgs } from './common';
import { toIsoMinor } from './money';
import { adAttributionFromUrl, type SyncAttribution } from './attribution';
import { syncOrderStatus, type SyncOrderStatus } from './order-status';

export interface SyncOrder {
  id: string;
  saleRef: string;
  orderNumber: string;
  backendOrderRef: string | null;
  status: SyncOrderStatus;
  totalMinor: number;
  currency: string;
  paymentProvider: string | null;
  paidAt: string | null;
  refunds: Array<{ amountMinor: number; at: string }>;
  attribution: SyncAttribution | null;
  funnelId: string | null;
  country: string | null;
  lines: Array<{ sku: string; quantity: number }>;
  createdAt: string;
  updatedAt: string;
}

interface OrderRow {
  id: string;
  saleRef: string;
  orderNumber: string;
  backendOrderNumber: string | null;
  status: string;
  capturedTotal: number;
  currencyCode: string;
  paymentProvider: string | null;
  refunds: unknown;
  attribution: unknown;
  address: unknown;
  lines: unknown;
  createdAt: Date;
  updatedAt: Date;
}

const ORDER_SELECT = {
  id: true, saleRef: true, orderNumber: true, backendOrderNumber: true, status: true, capturedTotal: true,
  currencyCode: true, paymentProvider: true, refunds: true, attribution: true, address: true, lines: true,
  createdAt: true, updatedAt: true,
} as const;

const COUNTRY = /^[A-Z]{2}$/;

const field = (value: unknown, key: string): unknown =>
  value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;

const list = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter((v): v is Record<string, unknown> => !!v && typeof v === 'object') : [];

function country(address: unknown): string | null {
  const code = field(address, 'countryCode');
  if (typeof code !== 'string') return null;
  const upper = code.trim().toUpperCase();
  return COUNTRY.test(upper) ? upper : null;
}

function funnelId(attribution: unknown): string | null {
  const id = field(attribution, 'funnelId');
  return typeof id === 'string' && id ? id : null;
}

export const isCod = (provider: string | null) => provider?.toUpperCase() === 'COD';

async function loadRelated(rows: OrderRow[]) {
  const db = getTenantPrisma();
  const refundIds = [...new Set(rows.flatMap((r) => list(r.refunds).map((x) => x.transactionId)).filter((v): v is string => typeof v === 'string'))];
  const variantRefs = [...new Set(rows.flatMap((r) => list(r.lines).map((l) => l.externalRef)).filter((v): v is string => typeof v === 'string'))];
  const [intents, refunds, variants] = await Promise.all([
    db.paymentIntent.findMany({ where: { saleRef: { in: rows.map((r) => r.saleRef) } }, select: { saleRef: true, capturedAt: true } }),
    refundIds.length ? db.transaction.findMany({ where: { id: { in: refundIds } }, select: { id: true, createdAt: true } }) : [],
    variantRefs.length ? db.catalogVariantView.findMany({ where: { externalVariantRef: { in: variantRefs } }, select: { externalVariantRef: true, sku: true } }) : [],
  ]);
  return {
    capturedAt: new Map(intents.filter((i) => i.capturedAt).map((i) => [i.saleRef, i.capturedAt as Date])),
    refundAt: new Map(refunds.map((r) => [r.id, r.createdAt])),
    sku: new Map(variants.filter((v) => v.sku).map((v) => [v.externalVariantRef, v.sku as string])),
  };
}

function toSyncOrder(row: OrderRow, related: Awaited<ReturnType<typeof loadRelated>>): SyncOrder {
  const status = syncOrderStatus(row.status);
  const currency = row.currencyCode.toUpperCase();
  const cod = isCod(row.paymentProvider);
  // COD is never captured online, so it has no payment time; the consumer ignores paidAt for COD.
  const paid = status !== 'PENDING' && !cod;
  // Orders are created on payment capture, so createdAt is the capture time when the intent has none.
  const paidAt = paid ? (related.capturedAt.get(row.saleRef) ?? row.createdAt).toISOString() : null;
  return {
    id: row.id,
    saleRef: row.saleRef,
    orderNumber: row.orderNumber,
    backendOrderRef: row.backendOrderNumber || null,
    status,
    totalMinor: toIsoMinor(row.capturedTotal, currency),
    currency,
    paymentProvider: row.paymentProvider,
    paidAt,
    refunds: list(row.refunds).map((r) => ({
      amountMinor: toIsoMinor(Number(r.amountMinor ?? 0), currency),
      at: (related.refundAt.get(String(r.transactionId)) ?? row.updatedAt).toISOString(),
    })),
    attribution: adAttributionFromUrl(field(row.attribution, 'firstSeenUrl') as string | undefined),
    funnelId: funnelId(row.attribution),
    country: country(row.address),
    lines: list(row.lines).map((l) => ({
      sku: related.sku.get(String(l.externalRef)) ?? String(l.externalRef ?? ''),
      quantity: Math.trunc(Number(l.quantity ?? 0)),
    })),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

// Ordered by (updatedAt, id): status changes and refunds bump updatedAt, so they are re-sent.
export async function readSyncOrders({ cursor, limit, now }: SyncPageArgs): Promise<SyncPage<SyncOrder>> {
  const after = cursor === undefined ? null : decodeCursor('orders', cursor);
  const conditions: object[] = [{ updatedAt: { lte: watermark(now) } }];
  if (after) {
    const at = new Date(after[0]);
    // The plain >= bound is what lets the planner seek orders(tenantId, updatedAt, id); the OR alone does not.
    conditions.push({ updatedAt: { gte: at } }, { OR: [{ updatedAt: { gt: at } }, { updatedAt: at, id: { gt: after[1] } }] });
  }
  const rows = (await getTenantPrisma().order.findMany({
    where: { AND: conditions },
    orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
    take: clampLimit(limit),
    select: ORDER_SELECT,
  })) as OrderRow[];
  if (rows.length === 0) return { items: [], nextCursor: null };
  const related = await loadRelated(rows);
  const last = rows[rows.length - 1];
  return {
    items: rows.map((r) => toSyncOrder(r, related)),
    nextCursor: encodeCursor('orders', [last.updatedAt.toISOString(), last.id]),
  };
}
