import { defineRoute } from '@/lib/api/define-route';
import { findTenantDomain, requestHost } from '@/lib/branding/domain-identity';
import { getPaymentConfig } from '@/lib/storefront/storefront-data.loaders';

// NEVER returns secrets: only the providers' public config for the request host's domain.
export const GET = defineRoute('GET /api/shop/payment-config', {}, async ({ request }) => {
  const domain = await findTenantDomain(requestHost(request));
  const { paypal, providers } = await getPaymentConfig('CHECKOUT', domain?.id ?? null);
  const publishableKey = providers?.card?.publishableKey as string | undefined;
  return {
    stripe: publishableKey ? { publishableKey, enabled: true } : null,
    paypal: paypal?.clientId ? { clientId: paypal.clientId, enabled: true } : null,
  };
});
