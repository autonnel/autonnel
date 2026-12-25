import { getTenantPrisma } from '../modules/platform/infra/prisma-tenant-extension';
import { convertMinor } from '../lib/currency/rates';
import { getCurrencySettings } from '../lib/currency/settings';
import { getSiteTimezone } from '../lib/config/keys';
import { listLlmModels } from '../lib/config/llm-models';
import { resolveLlmModel } from '../lib/ai/provider';
import { checkHasUnpublishedChanges } from '../components/page-editor/checkHasUnpublishedChanges';
import type { Page as EditorPage } from '../components/page-editor/types';
import { PrismaAttributionStore } from '../modules/acquisition-ads/infra/prisma/attribution.store';
import type { PluginLlmPort, PluginReadExternalConversion, PluginReadOrder, PluginReadPaymentIntent, PluginReadPort, ReadCursor } from '../lib/plugins/types';
import { FUNNEL_URL_SELECT, funnelUrlOf } from '../lib/funnels/funnel-url';
import { withFollowedDomains } from '../lib/funnels/followed-url';
import { makeTags } from './make-tags';
import { firstPageIdOf } from '../lib/funnel-step-order';
import { resolveVisibleFunnels } from '../lib/policy/visible-funnels';
import { getPermissionRepository } from '../lib/rbac/repository';
import { paymentMethodKey } from '../lib/analytics/payment-methods';
import { readOrdersByBuyer, readPaymentMethods, readPendingIntentsByBuyer } from './plugin-read-port-buyer';
import { readPaypalAccessTokens } from './plugin-read-port-paypal';
import { readAdCountryMetrics, readAdCreatives, readAdMetrics, readAdMetricsByHour, readAdSyncStatus } from './plugin-read-port-ads';

export const READ_SETTLE_LAG_MS = 30_000;
export const MAX_ROWS = 50_000;
const MAX_LIMIT = 5000;
const MAX_ORDER_VISITORS = 1000;
const MAX_ENGAGEMENT_VISITORS = 5000;
const VISITOR_CHUNK = 200;

const clampLimit = (limit: number) => Math.max(1, Math.min(MAX_LIMIT, Math.floor(limit) || 1));
const iso = (d: Date) => d.toISOString();

function cursorWindow(field: 'createdAt' | 'updatedAt', after?: ReadCursor) {
  const settled = { [field]: { lt: new Date(Date.now() - READ_SETTLE_LAG_MS) } };
  if (!after) return { AND: [settled] };
  const at = new Date(after.at);
  return { AND: [settled, { OR: [{ [field]: { gt: at } }, { [field]: at, id: { gt: after.id } }] }] };
}

export function assertMaxIds(name: string, ids: unknown[], max: number): void {
  if (ids.length > max) throw new Error(`${name}: at most ${max} visitor ids per call, got ${ids.length}`);
}

function nextCursor<T extends { id: string }>(rows: T[], limit: number, at: (row: T) => string): ReadCursor | null {
  const last = rows[rows.length - 1];
  return rows.length === limit && last ? { at: at(last), id: last.id } : null;
}

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

const ORDER_SELECT = {
  id: true, saleRef: true, status: true, capturedTotal: true, currencyCode: true,
  createdAt: true, updatedAt: true, lines: true, refunds: true, attribution: true,
} as const;

type OrderRow = {
  id: string; saleRef: string; status: string; capturedTotal: number; currencyCode: string;
  createdAt: Date; updatedAt: Date; lines: unknown; refunds: unknown; attribution: unknown;
};

const stringField = (value: unknown, key: string): string | null => {
  const v = value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;
  return typeof v === 'string' && v ? v : null;
};

// One row per sale: accepted upsells are merged into the same order's lines and capturedTotal.
async function toOrderRows(orders: OrderRow[]): Promise<PluginReadOrder[]> {
  if (orders.length === 0) return [];
  const intents = await getTenantPrisma().paymentIntent.findMany({
    where: { saleRef: { in: orders.map((o) => o.saleRef) } },
    select: { saleRef: true, checkoutSnapshot: true, createdAt: true },
  });
  const preferred = [...intents].sort((a, b) =>
    Number(stringField(b.checkoutSnapshot, 'visitorId') !== null) - Number(stringField(a.checkoutSnapshot, 'visitorId') !== null)
    || b.createdAt.getTime() - a.createdAt.getTime());
  const snapshotBySale = new Map<string, unknown>();
  for (const i of preferred) if (!snapshotBySale.has(i.saleRef)) snapshotBySale.set(i.saleRef, i.checkoutSnapshot);
  return orders.map((o) => {
    const snapshot = snapshotBySale.get(o.saleRef);
    return {
      id: o.id,
      saleRef: o.saleRef,
      status: o.status,
      capturedTotal: o.capturedTotal,
      currencyCode: o.currencyCode,
      createdAt: iso(o.createdAt),
      updatedAt: iso(o.updatedAt),
      visitorId: stringField(snapshot, 'visitorId') ?? stringField(o.attribution, 'visitorId'),
      funnelId: stringField(snapshot, 'funnelId'),
      lines: o.lines,
      refunds: o.refunds,
    };
  });
}

async function ordersByVisitors(visitorIds: string[]): Promise<PluginReadOrder[]> {
  const ids = [...new Set(visitorIds.filter(Boolean))];
  assertMaxIds('ordersByVisitors', ids, MAX_ORDER_VISITORS);
  if (ids.length === 0) return [];
  const db = getTenantPrisma();
  const saleRefs = new Set<string>();
  for (const chunk of chunks(ids, VISITOR_CHUNK)) {
    const [intents, attributed] = await Promise.all([
      db.paymentIntent.findMany({
        where: { OR: chunk.map((v) => ({ checkoutSnapshot: { path: ['visitorId'], equals: v } })) },
        select: { saleRef: true },
      }),
      db.order.findMany({
        where: { OR: chunk.map((v) => ({ attribution: { path: ['visitorId'], equals: v } })) },
        select: { saleRef: true },
      }),
    ]);
    for (const r of [...intents, ...attributed]) saleRefs.add(r.saleRef);
  }
  if (saleRefs.size === 0) return [];
  const orders = await db.order.findMany({
    where: { saleRef: { in: [...saleRefs] } },
    orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
    select: ORDER_SELECT,
  });
  const wanted = new Set(ids);
  return (await toOrderRows(orders as OrderRow[])).filter((o) => o.visitorId !== null && wanted.has(o.visitorId));
}

// Raw metadata can hold buyer and browser details, so plugins only get these derived fields.
function eventDetail(kind: string, metadata: unknown): { paymentMethod: string | null; buyerPicked: boolean } {
  const meta = metadata && typeof metadata === 'object' ? (metadata as Record<string, unknown>) : {};
  const items = meta.items && typeof meta.items === 'object' ? (meta.items as Record<string, unknown>) : {};
  return {
    paymentMethod: kind === 'payment_button_click' ? paymentMethodKey(meta.provider, meta.flow) : null,
    buyerPicked: kind === 'add_to_cart' && items.userInitiated === true,
  };
}

const INTENT_SELECT = {
  id: true, saleRef: true, provider: true, status: true, capturedAt: true, checkoutSnapshot: true, createdAt: true, updatedAt: true,
} as const;

type IntentRow = {
  id: string; saleRef: string; provider: string; status: string; capturedAt: Date | null;
  checkoutSnapshot: unknown; createdAt: Date; updatedAt: Date;
};

function upsellStepsOf(snapshot: unknown): number[] {
  const lines = snapshot && typeof snapshot === 'object' ? (snapshot as { lines?: unknown }).lines : null;
  if (!Array.isArray(lines)) return [];
  const steps = new Set<number>();
  for (const line of lines) {
    const index = line && typeof line === 'object' ? (line as { upsellIndex?: unknown }).upsellIndex : undefined;
    if (typeof index === 'number' && Number.isInteger(index) && index >= 0) steps.add(index + 1);
  }
  return [...steps].sort((a, b) => a - b);
}

function toPaymentIntent(row: IntentRow): PluginReadPaymentIntent {
  const snapshot = row.checkoutSnapshot;
  const buyer = snapshot && typeof snapshot === 'object' ? (snapshot as { buyer?: { address?: unknown } }).buyer : undefined;
  return {
    id: row.id,
    saleRef: row.saleRef,
    visitorId: stringField(snapshot, 'visitorId'),
    funnelId: stringField(snapshot, 'funnelId'),
    host: stringField(snapshot, 'host')?.toLowerCase() ?? null,
    provider: row.provider.toLowerCase(),
    paymentFlow: stringField(snapshot, 'paymentFlow'),
    status: row.status,
    capturedAt: row.capturedAt ? iso(row.capturedAt) : null,
    country: stringField(buyer?.address, 'countryCode') ?? stringField(buyer?.address, 'country'),
    upsellSteps: upsellStepsOf(snapshot),
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

async function paymentIntentsByVisitors(visitorIds: string[]): Promise<PluginReadPaymentIntent[]> {
  const ids = [...new Set(visitorIds.filter(Boolean))];
  assertMaxIds('paymentIntentsByVisitors', ids, MAX_ORDER_VISITORS);
  const db = getTenantPrisma();
  const rows: IntentRow[] = [];
  for (const chunk of chunks(ids, VISITOR_CHUNK)) {
    rows.push(...(await db.paymentIntent.findMany({
      where: { OR: chunk.map((v) => ({ checkoutSnapshot: { path: ['visitorId'], equals: v } })) },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: INTENT_SELECT,
    })) as IntentRow[]);
  }
  return rows.map(toPaymentIntent);
}

const EXTERNAL_CONVERSION_SELECT = {
  id: true, source: true, externalId: true, eventId: true, visitorId: true, funnelId: true, pageId: true,
  amountMinor: true, currencyCode: true, occurredAt: true, status: true, adsSkipReason: true, adsSentAt: true,
  createdAt: true, updatedAt: true,
} as const;

function toExternalConversion(r: Record<string, any>): PluginReadExternalConversion {
  return {
    ...(r as Omit<PluginReadExternalConversion, 'occurredAt' | 'adsSentAt' | 'createdAt' | 'updatedAt'>),
    occurredAt: iso(r.occurredAt),
    adsSentAt: r.adsSentAt ? iso(r.adsSentAt) : null,
    createdAt: iso(r.createdAt),
    updatedAt: iso(r.updatedAt),
  };
}

async function externalConversionsByVisitors(visitorIds: string[]): Promise<PluginReadExternalConversion[]> {
  const ids = [...new Set(visitorIds.filter(Boolean))];
  assertMaxIds('externalConversionsByVisitors', ids, MAX_ORDER_VISITORS);
  if (ids.length === 0) return [];
  const rows = await getTenantPrisma().externalConversion.findMany({
    where: { visitorId: { in: ids } },
    orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
    select: EXTERNAL_CONVERSION_SELECT,
  });
  return rows.map(toExternalConversion);
}

async function postbacksByEventIds(eventIds: string[]) {
  const ids = [...new Set(eventIds.filter(Boolean))];
  assertMaxIds('postbacksByEventIds', ids, MAX_ORDER_VISITORS);
  if (ids.length === 0) return [];
  const rows = await getTenantPrisma().postback.findMany({
    where: { eventId: { in: ids } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { eventId: true, destinationId: true, status: true, attemptCount: true, attempts: true },
  });
  return rows.map((r: { eventId: string; destinationId: string; status: string; attemptCount: number; attempts: unknown }) => {
    const latest = Array.isArray(r.attempts) ? r.attempts[r.attempts.length - 1] : undefined;
    const error = latest && typeof latest === 'object' ? (latest as Record<string, unknown>).error : undefined;
    return {
      eventId: r.eventId,
      destinationId: r.destinationId,
      status: r.status,
      attemptCount: r.attemptCount,
      lastError: typeof error === 'string' && error ? error : null,
    };
  });
}

async function attributionClickIds(visitorId: string) {
  const out = { fbclid: null as string | null, gclid: null as string | null, ttclid: null as string | null };
  const touch = await new PrismaAttributionStore(getTenantPrisma().adAttributionTouch).get(`attr:${visitorId}`);
  for (const c of touch?.clickIdentifiers ?? []) {
    if (c.rawParam === 'fbclid') out.fbclid = c.value.replace(/^fb\.\d+\.\d+\./, '');
    else if (c.rawParam === 'gclid') out.gclid = c.value;
    else if (c.rawParam === 'ttclid') out.ttclid = c.value;
  }
  return out;
}

async function pageContent(pageId: string): Promise<{ published: unknown | null; draftDiffers: boolean } | null> {
  const page = await getTenantPrisma().page.findFirst({
    where: { id: pageId },
    select: {
      status: true, editorType: true, publishedData: true, draftData: true,
      htmlContent: true, draftHtml: true, settings: true, draftSettings: true,
    },
  });
  if (!page) return null;
  if (page.status !== 'PUBLISHED') return { published: null, draftDiffers: true };
  const published = page.editorType === 'HTML'
    ? { html: page.htmlContent, settings: page.settings }
    : page.publishedData;
  return { published, draftDiffers: checkHasUnpublishedChanges(page as unknown as EditorPage) };
}

export function makePluginReadPort(): PluginReadPort {
  return {
    async activityEvents({ after, limit, kinds }) {
      const take = clampLimit(limit);
      const rows = await getTenantPrisma().userActivityEvent.findMany({
        where: { ...(kinds?.length ? { kind: { in: kinds } } : {}), ...cursorWindow('createdAt', after) },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take,
        select: {
          id: true, visitorId: true, sessionId: true, funnelId: true, pageId: true, stepId: true,
          kind: true, url: true, country: true, asn: true, metadata: true, occurredAt: true, createdAt: true,
        },
      });
      return {
        rows: rows.map(({ metadata, ...r }) => ({
          ...r,
          ...eventDetail(r.kind, metadata),
          occurredAt: iso(r.occurredAt),
          createdAt: iso(r.createdAt),
        })),
        next: nextCursor(rows, take, (r) => iso(r.createdAt)),
      };
    },

    async orders({ after, limit }) {
      const take = clampLimit(limit);
      const orders = (await getTenantPrisma().order.findMany({
        where: cursorWindow('updatedAt', after),
        orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
        take,
        select: ORDER_SELECT,
      })) as OrderRow[];
      return { rows: await toOrderRows(orders), next: nextCursor(orders, take, (o) => iso(o.updatedAt)) };
    },

    ordersByVisitors,

    async paymentIntents({ after, limit }) {
      const take = clampLimit(limit);
      const rows = (await getTenantPrisma().paymentIntent.findMany({
        where: cursorWindow('updatedAt', after),
        orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
        take,
        select: INTENT_SELECT,
      })) as IntentRow[];
      return { rows: rows.map(toPaymentIntent), next: nextCursor(rows, take, (r) => iso(r.updatedAt)) };
    },

    paymentIntentsByVisitors,

    async externalConversions({ after, limit, source }) {
      const take = clampLimit(limit);
      const rows = await getTenantPrisma().externalConversion.findMany({
        where: { ...(source ? { source } : {}), ...cursorWindow('updatedAt', after) },
        orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
        take,
        select: EXTERNAL_CONVERSION_SELECT,
      });
      return { rows: rows.map(toExternalConversion), next: nextCursor(rows, take, (r: { updatedAt: Date }) => iso(r.updatedAt)) };
    },

    externalConversionsByVisitors,
    postbacksByEventIds,
    attributionClickIds,
    adMetrics: readAdMetrics,
    adMetricsByHour: readAdMetricsByHour,
    adCountryMetrics: readAdCountryMetrics,
    adCreatives: readAdCreatives,
    adSyncStatus: readAdSyncStatus,

    ordersByBuyer: readOrdersByBuyer,
    pendingIntentsByBuyer: readPendingIntentsByBuyer,
    async paymentMethods() { return readPaymentMethods(); },
    paypalAccessTokens: readPaypalAccessTokens,
    async domains() {
      return getTenantPrisma().domain.findMany({ select: { id: true, host: true }, orderBy: [{ isPrimary: 'desc' }, { host: 'asc' }] });
    },
    tagKeys: (entity) => makeTags().keys(entity),
    async funnels() {
      const db = getTenantPrisma();
      const rows = await withFollowedDomains(db, await db.funnel.findMany({
        orderBy: { createdAt: 'asc' },
        select: { id: true, name: true, steps: true, ...FUNNEL_URL_SELECT },
      }));
      const tags = makeTags();
      const [tagKeys, held] = await Promise.all([tags.keys('funnel'), tags.attributesOf('funnel', rows.map((f) => f.id))]);
      const defaultKey = tagKeys.find((k) => k.isDefault)?.name ?? '';
      const funnels = rows.map((f) => ({
        id: f.id,
        name: f.name,
        tags: held.get(f.id)?.[defaultKey] ?? [],
        attributes: held.get(f.id) ?? {},
        steps: (Array.isArray(f.steps) ? (f.steps as Array<{ pageId?: unknown; stepSlug?: unknown }>) : [])
          .filter((s) => typeof s?.pageId === 'string' && typeof s?.stepSlug === 'string')
          .map((s) => ({ pageId: s.pageId as string, stepSlug: s.stepSlug as string })),
        url: ((url) => url && { host: url.domain, path: url.path })(funnelUrlOf(f)),
      }));
      const pageIds = [...new Set(funnels.flatMap((f) => f.steps.map((s) => s.pageId)))];
      const pages = pageIds.length === 0 ? [] : await db.page.findMany({ where: { id: { in: pageIds } }, select: { id: true, type: true } });
      const typeById = new Map(pages.map((p) => [p.id, p.type as string | null]));
      return funnels.map((f) => ({ ...f, firstPageId: firstPageIdOf(f.steps, typeById) }));
    },

    async catalogProducts() {
      const db = getTenantPrisma();
      const products = await db.catalogProductView.findMany({
        where: { deletedAtSource: null },
        orderBy: { title: 'asc' },
        select: { id: true, externalProductRef: true, title: true },
      });
      if (products.length === 0) return [];
      const variants = await db.catalogVariantView.findMany({
        where: { productViewId: { in: products.map((p) => p.id) } },
        orderBy: { externalVariantRef: 'asc' },
        select: { productViewId: true, externalVariantRef: true },
      });
      return products.map((p) => ({
        productId: p.externalProductRef,
        title: p.title,
        variantIds: variants.filter((v) => v.productViewId === p.id).map((v) => v.externalVariantRef),
      }));
    },

    async pageEngagement({ pageId, from, to, visitorIds }) {
      if (visitorIds) assertMaxIds('pageEngagement', visitorIds, MAX_ENGAGEMENT_VISITORS);
      const rows = await getTenantPrisma().pageEngagement.findMany({
        where: {
          pageId,
          occurredAt: { gte: new Date(from), lt: new Date(to) },
          ...(visitorIds ? { visitorId: { in: visitorIds } } : {}),
        },
        orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
        take: MAX_ROWS + 1,
        select: { visitorId: true, maxScrollPct: true, viewportPct: true, activeMs: true },
      });
      return { rows: rows.slice(0, MAX_ROWS), truncated: rows.length > MAX_ROWS };
    },

    pageContent,

    async paymentErrors({ funnelId, from, to, limit }) {
      const rows = await getTenantPrisma().userActivityEvent.findMany({
        where: { funnelId, kind: 'payment_error', occurredAt: { gte: new Date(from), lt: new Date(to) } },
        orderBy: { occurredAt: 'desc' },
        take: clampLimit(limit),
        select: { occurredAt: true, metadata: true },
      });
      return rows.map((r) => ({
        occurredAt: iso(r.occurredAt),
        provider: stringField(r.metadata, 'provider'),
        message: stringField(r.metadata, 'message'),
      }));
    },

    convertMinor: (amountMinor, from, to, date) => convertMinor(amountMinor, from, to, date),
    visibleFunnels: (userId) => resolveVisibleFunnels({ id: userId }),
    userCode: (userId) => getPermissionRepository().getUserCode(userId),
    members: async () => (await getPermissionRepository().listAllUsersWithRoles()).map(({ id, name, code }) => ({ id, name, code })),
    reportingCurrency: async () => (await getCurrencySettings()).reportingCurrency,
    siteTimezone: () => getSiteTimezone(),
  };
}

export function makePluginLlmPort(): PluginLlmPort {
  return {
    async textModels() {
      return (await listLlmModels())
        .filter((m) => m.type === 'text')
        .map((m) => ({ name: m.name, isDefault: m.isDefault === true }));
    },
    async resolve(name) {
      const { model, modelId } = await resolveLlmModel(name);
      return { model, modelId };
    },
  };
}
