import { getCheckoutGuards } from '@/lib/plugins/registry';
import type { CheckoutGuardInput } from '@/lib/plugins/types';
import { makePluginRuntime } from '@/composition/plugin-runtime';
import { createLogger } from '@/lib/logger';
import { DEFERRED_CONTACT_EMAIL } from '@/modules/storefront-checkout/domain/value-objects/deferred-contact';
import { resolvePreviousOrderUrl } from './previous-order-url';

const logger = createLogger('CheckoutGuard');

export interface CheckoutDenial {
  code: string;
  message: string | null;
  previousOrderUrl: string | null;
}

export function normalizeGuardEmail(raw: string | null | undefined): string | null {
  const email = raw?.trim().toLowerCase();
  if (!email || email === DEFERRED_CONTACT_EMAIL) return null;
  return email;
}

export async function runCheckoutGuards(input: CheckoutGuardInput): Promise<CheckoutDenial | null> {
  for (const { pluginName, handle } of getCheckoutGuards()) {
    let result;
    try {
      result = await handle(input, makePluginRuntime(pluginName));
    } catch (error) {
      logger.error('checkout guard failed, letting the checkout through', { plugin: pluginName, error });
      continue;
    }
    if (!result || result.allow) continue;
    return {
      code: result.code,
      message: result.message ?? null,
      previousOrderUrl: result.previousSaleRef ? await safePreviousOrderUrl(result.previousSaleRef, input.host) : null,
    };
  }
  return null;
}

async function safePreviousOrderUrl(saleRef: string, host: string | null): Promise<string | null> {
  try {
    return await resolvePreviousOrderUrl(saleRef, host);
  } catch (error) {
    logger.error('previous order url lookup failed, denying without it', { saleRef, error });
    return null;
  }
}
