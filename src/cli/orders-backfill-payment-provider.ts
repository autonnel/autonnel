import { getBasePrisma } from '@/lib/db';
import { runWithTenant } from '@/lib/tenant/context';

const BATCH_SIZE = 5000;

async function backfillBatch(tenantId: string): Promise<number> {
  return getBasePrisma().$executeRaw`
    UPDATE orders o
    SET "paymentProvider" = pi.provider
    FROM (
      SELECT DISTINCT ON ("saleRef") "saleRef", provider
      FROM payment_intents
      WHERE "tenantId" = ${tenantId}
      ORDER BY "saleRef", "createdAt"
    ) pi
    WHERE o.id IN (
      SELECT o2.id
      FROM orders o2
      WHERE o2."tenantId" = ${tenantId}
        AND o2."paymentProvider" IS NULL
        AND EXISTS (
          SELECT 1 FROM payment_intents p2
          WHERE p2."tenantId" = ${tenantId} AND p2."saleRef" = o2."saleRef"
        )
      LIMIT ${BATCH_SIZE}
    )
      AND o."tenantId" = ${tenantId}
      AND o."saleRef" = pi."saleRef"
      AND o."paymentProvider" IS NULL`;
}

export async function backfillOrderPaymentProviders(tenantId: string): Promise<number> {
  let total = 0;
  for (;;) {
    const updated = await backfillBatch(tenantId);
    if (updated === 0) return total;
    total += updated;
  }
}

export async function runOrdersBackfillPaymentProvider(_args: string[]): Promise<void> {
  try {
    const tenants = await getBasePrisma().order.findMany({ distinct: ['tenantId'], select: { tenantId: true } });
    for (const { tenantId } of tenants) {
      const updated = await runWithTenant(tenantId, () => backfillOrderPaymentProviders(tenantId));
      process.stdout.write(`tenant ${tenantId}: orders given a payment provider ${updated}\n`);
    }
    if (tenants.length === 0) process.stdout.write('No orders found.\n');
  } catch (err) {
    process.stderr.write(`Error: ${(err as Error).message}\n`);
    process.exit(1);
  }
}
