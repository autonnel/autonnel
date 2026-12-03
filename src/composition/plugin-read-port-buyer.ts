import { getBasePrisma } from '../lib/db';
import { getCurrentTenantId } from '../lib/tenant/context';
import { getAllProviders } from '../lib/adapters/payment/registry';
import '../lib/adapters/payment/providers';
import { normalizeGuardEmail } from '../lib/checkout/run-checkout-guards';
import type { PluginReadBuyerIntent, PluginReadBuyerOrder } from '../lib/plugins/types';

const MAX_BUYER_ORDERS = 500;
const MAX_BUYER_INTENTS = 100;

interface BuyerArgs { email: string | null; visitorId: string | null; since: string }

function buyerParams({ email, visitorId, since }: BuyerArgs) {
  const normalized = normalizeGuardEmail(email);
  if (!normalized && !visitorId) return null;
  const params: unknown[] = [getCurrentTenantId(), new Date(since)];
  const emailParam = normalized ? params.push(normalized) : 0;
  const visitorParam = visitorId ? params.push(visitorId) : 0;
  return { params, emailParam, visitorParam };
}

type OrderRow = Omit<PluginReadBuyerOrder, 'createdAt'> & { createdAt: Date };
type IntentRow = Omit<PluginReadBuyerIntent, 'createdAt'> & { createdAt: Date };

export async function readOrdersByBuyer(args: BuyerArgs): Promise<PluginReadBuyerOrder[]> {
  const built = buyerParams(args);
  if (!built) return [];
  const match = [
    built.emailParam && `"customerEmail" = $${built.emailParam}`,
    built.visitorParam && `attribution @> jsonb_build_object('visitorId', $${built.visitorParam}::text)`,
  ].filter(Boolean).join(' OR ');
  const rows = await getBasePrisma().$queryRawUnsafe<OrderRow[]>(
    `SELECT "saleRef", status, "capturedTotal", "currencyCode", "createdAt", "paymentProvider",
       attribution->>'storefrontHost' AS host, attribution->>'funnelId' AS "funnelId"
     FROM orders
     WHERE "tenantId" = $1 AND "createdAt" >= $2 AND (${match})
     ORDER BY "createdAt" DESC
     LIMIT ${MAX_BUYER_ORDERS}`,
    ...built.params,
  );
  return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
}

export async function readPendingIntentsByBuyer(args: BuyerArgs): Promise<PluginReadBuyerIntent[]> {
  const built = buyerParams(args);
  if (!built) return [];
  const match = [
    built.emailParam && `("checkoutSnapshot"->'buyer'->>'channel' = 'email' AND "checkoutSnapshot"->'buyer'->>'normalized' = $${built.emailParam})`,
    built.visitorParam && `"checkoutSnapshot"->>'visitorId' = $${built.visitorParam}`,
  ].filter(Boolean).join(' OR ');
  const rows = await getBasePrisma().$queryRawUnsafe<IntentRow[]>(
    `SELECT pi."saleRef", pi.provider, pi."amountMinor", pi."currencyCode", pi."createdAt",
       pi."checkoutSnapshot"->>'host' AS host, pi."checkoutSnapshot"->>'funnelId' AS "funnelId"
     FROM payment_intents pi
     WHERE pi."tenantId" = $1 AND pi."createdAt" >= $2 AND pi.status IN ('PROCESSING', 'AUTHORIZED')
       AND (${match.replaceAll('"checkoutSnapshot"', 'pi."checkoutSnapshot"')})
       AND NOT EXISTS (SELECT 1 FROM orders o WHERE o."tenantId" = pi."tenantId" AND o."saleRef" = pi."saleRef")
     ORDER BY pi."createdAt" DESC
     LIMIT ${MAX_BUYER_INTENTS}`,
    ...built.params,
  );
  return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
}

export function readPaymentMethods(): Array<{ provider: string; displayName: string }> {
  return getAllProviders().map((p) => ({ provider: p.dbProvider, displayName: p.displayName }));
}
