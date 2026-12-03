import { getPluginOrderFacts } from '@/lib/plugins/registry';
import { makePluginRuntime } from '@/composition/plugin-runtime';
import { createLogger } from '@/lib/logger';
import type { OrderFact } from '@/lib/plugins/types';

const logger = createLogger('OrderFacts');

function sanitize(fact: OrderFact): OrderFact {
  const { href, ...rest } = fact;
  return href && /^https:\/\//i.test(href) ? { ...rest, href } : rest;
}

export async function loadPluginOrderFacts(
  order: { saleRef: string; paymentProvider: string | null },
  locals: object | undefined,
): Promise<OrderFact[]> {
  const out: OrderFact[] = [];
  for (const { pluginName, orderFacts } of getPluginOrderFacts()) {
    try {
      const facts = await orderFacts(makePluginRuntime(pluginName, locals as Parameters<typeof makePluginRuntime>[1]), order);
      if (Array.isArray(facts)) out.push(...facts.map(sanitize));
    } catch (err) {
      logger.warn('orderFacts failed', { plugin: pluginName, saleRef: order.saleRef, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return out;
}
