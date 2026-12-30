import { getBasePrisma } from '@/lib/db';
import { getCurrentTenantId } from '@/lib/tenant/context';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const VISITOR_BATCH = 1000;
// The payment script never loaded, so the buyer could not have started this checkout with it.
const SDK_CODES = new Set(['sdk_load_failed', 'sdk_timeout']);

export interface CheckoutRef {
  id: string;
  saleRef: string;
  visitorId?: string | null;
  countryCode?: string | null;
  unpaid?: boolean;
  createdAt: string;
}

export interface CheckoutError {
  summary: string;
  detail: string;
}

export interface CheckoutFacts {
  country: string | null;
  error: CheckoutError | null;
}

export interface CheckoutStart {
  saleRef: string;
  visitorId: string;
  at: number;
}

export interface ErrorEvent {
  visitorId: string;
  at: number;
  message: string;
}

// Card field errors arrive as serialized JSON, often cut off, so they are matched rather than parsed.
export function summarizePaymentError(raw: string): string {
  const text = raw.trim();
  const issue = /\\*"issue\\*"\s*:\s*\\*"([A-Z0-9_]+)/.exec(text);
  if (issue) return issue[1];
  if (text.startsWith('{')) {
    const message = /"message"\s*:\s*"([^"\\]+)/.exec(text) ?? /"stack"\s*:\s*"([^"\\]+)/.exec(text);
    if (message) return message[1].replace(/^\w*Error:\s*/, '').trim();
  }
  return text.split('\n')[0].replace(/^\w*Error:\s*/, '').trim();
}

// An error belongs to the checkout the visitor had already started within the last day. With none
// started, it belongs to one that follows within the hour (a failed attempt before a good one).
export function latestErrorBySale(starts: readonly CheckoutStart[], errors: readonly ErrorEvent[]): Map<string, ErrorEvent> {
  const byVisitor = new Map<string, CheckoutStart[]>();
  for (const s of [...starts].sort((a, b) => a.at - b.at)) {
    const list = byVisitor.get(s.visitorId);
    if (list) list.push(s);
    else byVisitor.set(s.visitorId, [s]);
  }
  const latest = new Map<string, ErrorEvent>();
  for (const error of errors) {
    const visits = byVisitor.get(error.visitorId) ?? [];
    const owner =
      visits.filter((s) => s.at <= error.at && error.at - s.at <= DAY).at(-1) ??
      visits.find((s) => s.at > error.at && s.at - error.at <= HOUR);
    if (!owner) continue;
    const held = latest.get(owner.saleRef);
    if (!held || held.at < error.at) latest.set(owner.saleRef, error);
  }
  return latest;
}

export async function loadCheckoutFacts(items: readonly CheckoutRef[]): Promise<Map<string, CheckoutFacts>> {
  const facts = new Map<string, CheckoutFacts>();
  const visitorIds = [...new Set(items.flatMap((i) => (i.visitorId ? [i.visitorId] : [])))];
  const countries = new Map<string, string>();
  const errors = new Map<string, ErrorEvent>();
  if (visitorIds.length > 0) {
    const times = items.map((i) => Date.parse(i.createdAt));
    const from = new Date(times.reduce((a, b) => Math.min(a, b)) - 2 * DAY);
    const to = new Date(times.reduce((a, b) => Math.max(a, b)) + DAY);
    for (let i = 0; i < visitorIds.length; i += VISITOR_BATCH) {
      const batch = visitorIds.slice(i, i + VISITOR_BATCH);
      for (const [visitorId, country] of await loadCountries(batch)) countries.set(visitorId, country);
      const events = await loadErrors(batch, from, to);
      if (events.length === 0) continue;
      const starts = await loadStarts([...new Set(events.map((e) => e.visitorId))], from, to);
      for (const [saleRef, error] of latestErrorBySale(starts, events)) errors.set(saleRef, error);
    }
  }
  for (const item of items) {
    const visited = item.visitorId ? (countries.get(item.visitorId) ?? null) : null;
    const error = errors.get(item.saleRef);
    facts.set(item.id, {
      // PayPal Express checkouts store a placeholder US address until the buyer pays.
      country: item.unpaid ? visited : (item.countryCode ?? visited),
      error: error ? { summary: summarizePaymentError(error.message), detail: error.message } : null,
    });
  }
  return facts;
}

async function loadCountries(visitorIds: string[]): Promise<Array<[string, string]>> {
  const rows = await getBasePrisma().$queryRaw<Array<{ visitorId: string; country: string }>>`
    SELECT v.id AS "visitorId", e.country
    FROM unnest(${visitorIds}::text[]) AS v(id)
    CROSS JOIN LATERAL (
      SELECT country FROM user_activity_events
      WHERE "tenantId" = ${getCurrentTenantId()} AND "visitorId" = v.id AND country IS NOT NULL
      ORDER BY "occurredAt" DESC LIMIT 1
    ) e`;
  return rows.map((r) => [r.visitorId, r.country]);
}

async function loadErrors(visitorIds: string[], from: Date, to: Date): Promise<ErrorEvent[]> {
  const rows = await getBasePrisma().userActivityEvent.findMany({
    where: { tenantId: getCurrentTenantId(), visitorId: { in: visitorIds }, kind: 'payment_error', occurredAt: { gte: from, lte: to } },
    select: { visitorId: true, occurredAt: true, metadata: true },
  });
  return rows.flatMap((r) => {
    const { message, code } = (r.metadata ?? {}) as { message?: unknown; code?: unknown };
    if (typeof code === 'string' && SDK_CODES.has(code)) return [];
    const text = typeof message === 'string' && message.trim() ? message : typeof code === 'string' ? code : '';
    return text ? [{ visitorId: r.visitorId, at: r.occurredAt.getTime(), message: text }] : [];
  });
}

async function loadStarts(visitorIds: string[], from: Date, to: Date): Promise<CheckoutStart[]> {
  const rows = await getBasePrisma().$queryRaw<Array<{ saleRef: string; visitorId: string; createdAt: Date }>>`
    SELECT "saleRef", "checkoutSnapshot"->>'visitorId' AS "visitorId", "createdAt"
    FROM payment_intents
    WHERE "tenantId" = ${getCurrentTenantId()}
      AND "createdAt" >= (${from.toISOString()}::text::timestamptz AT TIME ZONE 'UTC')
      AND "createdAt" <= (${to.toISOString()}::text::timestamptz AT TIME ZONE 'UTC')
      AND "checkoutSnapshot"->>'visitorId' = ANY(${visitorIds}::text[])`;
  return rows.map((r) => ({ saleRef: r.saleRef, visitorId: r.visitorId, at: r.createdAt.getTime() }));
}
