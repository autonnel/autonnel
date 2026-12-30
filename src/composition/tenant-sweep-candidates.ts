import { getBasePrisma } from '../lib/db';

export type TenantSweep =
  | 'ads'
  | 'ads.postback'
  | 'payments'
  | 'analytics.conversion'
  | 'currency.rates'
  | 'commerce.catalog-sync'
  | 'fulfillment.sync'
  | 'email.dispatch'
  | 'recall.dispatch'
  | 'agent.watches';

export type TenantSweepCandidates = Record<TenantSweep, string[]>;

const AGENT_ACTIVITY_MS = 3 * 24 * 60 * 60_000;

const ids = (rows: Array<{ tenantId: string }>) => rows.map((r) => r.tenantId);

// Later tenants lose out when a tick runs out of time, so the order changes every tick.
function shuffled(list: Iterable<string>): string[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

// On a multi-tenant host most tenants have nothing to sweep. Each sweep costs cache writes and
// queries, so it only runs for tenants holding the rows or settings it works on.
export async function findTenantSweepCandidates(tenantIds: readonly string[], now = Date.now()): Promise<TenantSweepCandidates> {
  const db = getBasePrisma();
  const tenantId = { in: [...tenantIds] };
  const by = ['tenantId'] satisfies ['tenantId'];
  const configured = (configKey: string) =>
    db.configEntry.findMany({ where: { tenantId, configKey }, select: { tenantId: true, value: true } })
      .then((rows) => ids(rows.filter((r) => r.value !== null)));

  // In sequence: a scheduled run shares a small connection pool with the sweeps.
  const ads = await db.adAccountConnection.groupBy({ by, where: { tenantId } });
  const postbacks = await db.postback.groupBy({ by, where: { tenantId, status: 'PENDING' } });
  const payments = await db.paymentIntent.groupBy({
    by,
    where: {
      tenantId,
      OR: [{ status: 'PROCESSING' }, { status: 'AUTHORIZED', captureDeferred: true }, { handoffDeferred: true }, { pendingUpsellSince: { not: null } }],
    },
  });
  const orders = await db.order.groupBy({ by, where: { tenantId } });
  const emails = await db.dispatch.groupBy({ by, where: { tenantId, status: 'FAILED' } });
  const recalls = await db.recallAttempt.groupBy({ by, where: { tenantId, status: 'active' } });
  const watches = await db.agentWatch.groupBy({ by, where: { tenantId } });
  const goals = await db.agentGoal.groupBy({ by, where: { tenantId } });
  const chats = await db.agentConversation.groupBy({ by, where: { tenantId, updatedAt: { gte: new Date(now - AGENT_ACTIVITY_MS) } } });
  const commerce = await configured('ecommerce.config');
  const analysis = await configured('notifications.conversion_analysis.frequency_minutes');

  const withCommerce = new Set(commerce);
  return {
    ads: shuffled(ids(ads)),
    'ads.postback': shuffled(ids(postbacks)),
    payments: shuffled(ids(payments)),
    'analytics.conversion': shuffled(analysis),
    'currency.rates': shuffled(new Set(ids([...ads, ...orders]))),
    'commerce.catalog-sync': shuffled(commerce),
    'fulfillment.sync': shuffled(ids(orders).filter((id) => withCommerce.has(id))),
    'email.dispatch': shuffled(ids(emails)),
    'recall.dispatch': shuffled(ids(recalls)),
    'agent.watches': shuffled(new Set(ids([...watches, ...goals, ...chats]))),
  };
}
