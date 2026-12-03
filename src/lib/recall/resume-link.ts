import { pickPageHost } from '@/modules/authoring/domain/page-domains';

// Recall resume link: send an abandoned shopper back to the funnel checkout step, carrying the query
// of their first landing URL (click ids, UTMs) so the recovered sale still attributes to the ad,
// their visitor id (anid), and the campaign coupon (auto-applied via ?coupon=CODE). No signature:
// the funnel URL is public and the coupon is validated server-side.

// Identity and operator-only params never ride along; the campaign coupon replaces any original one.
const NON_CARRIED_PARAMS = new Set(['anid', 'goid', '_ad', '_ab', 'coupon']);

interface FunnelStepJson {
  stepSlug?: string;
  pageId?: string;
}

interface OrderAttribution {
  visitorId?: string;
  funnelId?: string;
  firstSeenUrl?: string;
  storefrontHost?: string;
}

interface ActivityEventRow {
  funnelId: string | null;
  url: string | null;
}

interface IntentSnapshot {
  visitorId?: string | null;
  funnelId?: string | null;
  host?: string | null;
}

export interface ResumeLinkPrisma {
  order: { findFirst(args: unknown): Promise<{ attribution: unknown } | null> };
  paymentIntent?: { findFirst(args: unknown): Promise<{ checkoutSnapshot: unknown } | null> };
  userActivityEvent: {
    findFirst(args: unknown): Promise<ActivityEventRow | null>;
  };
  funnel: { findUnique(args: unknown): Promise<{ steps: unknown } | null> };
  page: { findMany(args: unknown): Promise<Array<{ id: string; type: string }>> };
  pageDomain: {
    findMany(args: unknown): Promise<Array<{ createdAt: Date; isDefault: boolean; domain: { id: string; host: string; isPrimary: boolean } }>>;
  };
}

export function assembleResumeUrl(input: {
  host: string;
  funnelId: string;
  checkoutStepSlug: string;
  visitorId: string | null;
  coupon?: string | null;
  carriedParams?: URLSearchParams | null;
}): string {
  const qs = new URLSearchParams();
  for (const [key, value] of input.carriedParams ?? []) {
    if (!NON_CARRIED_PARAMS.has(key)) qs.append(key, value);
  }
  if (input.visitorId) qs.set('anid', input.visitorId);
  if (input.coupon) qs.set('coupon', input.coupon);
  const query = qs.toString() ? `?${qs.toString()}` : '';
  const path = `/n/${input.funnelId}/${input.checkoutStepSlug}`;
  const protocol = input.host.includes('localhost') ? 'http' : 'https';
  return `${protocol}://${input.host}${path}${query}`;
}

export async function buildRecallResumeUrl(
  db: ResumeLinkPrisma,
  saleRef: string,
  opts: { coupon?: string | null } = {},
): Promise<string | null> {
  const order = await db.order.findFirst({ where: { saleRef }, select: { attribution: true } });
  const attribution = { ...(await intentAttribution(db, order ? null : saleRef)), ...((order?.attribution ?? {}) as OrderAttribution) };
  const visitorId = attribution.visitorId ?? null;
  if (!visitorId) return null;

  // Prefer the snapshot captured on the order; fall back to the visitor's raw activity events
  // (anid is the only shared identifier — the order's checkout sessionId is a different id space).
  let funnelId = attribution.funnelId ?? null;
  let entryFirstUrl = attribution.firstSeenUrl ?? null;

  if (!funnelId) {
    const recent = await db.userActivityEvent.findFirst({
      where: { visitorId, funnelId: { not: null } },
      orderBy: { occurredAt: 'desc' },
      select: { funnelId: true },
    });
    funnelId = recent?.funnelId ?? null;
  }
  if (!funnelId) return null;

  if (!entryFirstUrl) {
    const firstView = await db.userActivityEvent.findFirst({
      where: { visitorId, kind: 'page_view' },
      orderBy: { occurredAt: 'asc' },
      select: { url: true },
    });
    entryFirstUrl = firstView?.url ?? null;
  }

  let entryHost: string | null = null;
  if (entryFirstUrl) {
    try {
      entryHost = new URL(entryFirstUrl).host;
    } catch {
      entryHost = null;
    }
  }

  const funnel = await db.funnel.findUnique({ where: { id: funnelId }, select: { steps: true } });
  const steps = Array.isArray(funnel?.steps) ? (funnel!.steps as FunnelStepJson[]) : [];
  const pageIds = steps.map((s) => s.pageId).filter((id): id is string => Boolean(id));
  if (pageIds.length === 0) return null;

  const pages = await db.page.findMany({ where: { id: { in: pageIds } }, select: { id: true, type: true } });
  const checkoutPageIds = new Set(pages.filter((p) => p.type.toUpperCase() === 'CHECKOUT').map((p) => p.id));
  const checkoutStep = steps.find((s) => s.pageId && checkoutPageIds.has(s.pageId));
  if (!checkoutStep?.stepSlug) return null;

  const attached = await db.pageDomain.findMany({
    where: { pageId: checkoutStep.pageId },
    select: { createdAt: true, isDefault: true, domain: { select: { id: true, host: true, isPrimary: true } } },
  });
  const checkoutHost = pickPageHost(attached.map((a) => ({ ...a.domain, isDefault: a.isDefault, attachedAt: a.createdAt })));

  const host = attribution.storefrontHost ?? entryHost ?? checkoutHost;
  if (!host) return null;

  // The checkout host is captured server-side at submit, so it wins over the client-reported entry URL.
  return assembleResumeUrl({
    host,
    funnelId,
    checkoutStepSlug: checkoutStep.stepSlug,
    visitorId,
    coupon: opts.coupon,
    carriedParams: queryOf(entryFirstUrl),
  });
}

function queryOf(url: string | null): URLSearchParams | null {
  if (!url) return null;
  try {
    return new URL(url).searchParams;
  } catch {
    return null;
  }
}

// A checkout abandoned before payment has no Order yet; its PaymentIntent snapshot carries the
// same visitor/funnel/host. The ref is a saleRef or, for submit-enrolled recalls, a session id.
async function intentAttribution(db: ResumeLinkPrisma, ref: string | null): Promise<OrderAttribution> {
  if (!ref || !db.paymentIntent) return {};
  const intent = await db.paymentIntent.findFirst({
    where: { OR: [{ saleRef: ref }, { checkoutSnapshot: { path: ['sessionId'], equals: ref } }] },
    select: { checkoutSnapshot: true },
    orderBy: { updatedAt: 'desc' },
  });
  const snap = (intent?.checkoutSnapshot ?? {}) as IntentSnapshot;
  return {
    visitorId: snap.visitorId ?? undefined,
    funnelId: snap.funnelId ?? undefined,
    storefrontHost: snap.host ?? undefined,
  };
}
