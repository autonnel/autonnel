import { getBasePrisma } from '@/lib/db';
import { makePlatform } from '@/composition/make-platform';
import { OutboxDrainService } from '@/modules/platform/infra/outbox-event-publisher';
import { registerAllJobHandlers } from '@/composition/register-job-handlers';
import { makeEventDelivery, materializeOrder } from '@/composition/make-event-delivery';
import { createLogger } from '@/lib/logger';

const logger = createLogger('CheckoutDrain');

const MAX_CYCLES = 6;

type CfLocals = { cfContext?: { waitUntil(p: Promise<unknown>): void } };

// A shopper completing payment lands on the SSR-only thank-you page, which can only render an Order
// row that already exists. Only the Order is created inline, from this sale's payment.captured event;
// that event's other consumers (ad and plugin postbacks, notifications) make outbound calls the buyer
// must not wait for, so the event stays queued for the regular drain, which re-runs the idempotent
// order step harmlessly. Without the event (or if creation fails) the old inline drain is the fallback,
// still WITHOUT waiting on pollPendingJobs, whose commerce.handoff jobs can hit a slow backend.
export async function runCheckoutDrain(tenantId: string, saleRef: string, locals: unknown): Promise<void> {
  const db = getBasePrisma();
  const orderExists = async () =>
    !!(await db.order.findFirst({ where: { tenantId, saleRef }, select: { id: true } }));
  try {
    registerAllJobHandlers();
    if (await orderExists()) return;
    const captured = await db.jobOutbox.findFirst({
      where: { tenantId, type: 'payment.captured', correlation: { path: ['saleRef'], equals: saleRef } },
      orderBy: { createdAt: 'desc' },
    });
    if (captured) {
      await materializeOrder(
        {
          eventId: captured.eventId,
          type: captured.type,
          tenantId: captured.tenantId,
          occurredAt: captured.occurredAt,
          payload: captured.payload,
          correlation: captured.correlation,
        } as never,
        locals,
      ).catch((error) => logger.warn('inline order creation failed; draining instead', { saleRef, error }));
      if (await orderExists()) return;
    }

    const platform = makePlatform(locals as CfLocals);
    const outbox = new OutboxDrainService(db, makeEventDelivery(locals));
    const ownSale = (row: { payload: unknown; correlation: unknown }) =>
      JSON.stringify([row.payload, row.correlation]).includes(saleRef);
    for (let i = 0; i < MAX_CYCLES; i++) {
      await outbox.drain({ prioritize: ownSale, stopWhen: orderExists });
      if (await orderExists()) return;
      await platform.pollPendingJobs.poll();
      if (await orderExists()) return;
    }
    logger.warn('order not materialized after inline drain; cron will catch up', { saleRef });
  } catch (error) {
    logger.error('inline checkout drain failed; cron will catch up', { error });
  }
}
