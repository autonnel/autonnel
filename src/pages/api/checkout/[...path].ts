import type { APIContext } from 'astro';
import { requestHost } from '@/lib/branding/domain-identity';
import { makeStorefrontCheckout } from '@/composition/make-storefront-checkout';
import { CHECKOUT_SESSION_COOKIE, storefrontCheckoutDepsFromLocals } from '@/composition/storefront-runtime';
import { checkoutRequestInfo } from '@/composition/payment-request-context';
import { handleCheckoutRequest } from '@/modules/storefront-checkout/infra/checkout-api-adapter';
import { resolveCheckoutLocale } from '@/modules/storefront-checkout/application/resolve-locale';
import { makeAcquisitionAds } from '@/composition/make-acquisition-ads';
import { createAdsDepsForRequest } from '@/composition/make-ads-deps';
import { createLogger } from '@/lib/logger';

export const prerender = false;

const logger = createLogger('CheckoutApiRoute');

const COOKIE = CHECKOUT_SESSION_COOKIE;
const ATTRIBUTION_TTL_SEC = 60 * 60 * 24 * 30;

function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get('cookie');
  if (!header) return null;
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return null;
}

function readSessionCookie(request: Request): string | null {
  return readCookie(request, COOKIE);
}

// Bridges the first-touch attribution stored under the visitor anid to the checkout
// sessionId so recordConversion can resolve click identifiers for the sale.
async function bridgeAttribution(context: APIContext, anid: string, sessionId: string): Promise<void> {
  const ads = await makeAcquisitionAds(await createAdsDepsForRequest(context.locals));
  const touch = await ads.attributionStore.get(`attr:${anid}`);
  if (!touch) return;
  await ads.attributionStore.put({ key: `attr:${sessionId}`, touch, ttlSec: ATTRIBUTION_TTL_SEC });
}

function clientAddressOf(context: APIContext): string | undefined {
  try { return context.clientAddress; } catch { return undefined; }
}

// Unauthenticated shopper endpoint: the signed session cookie is the only credential.
export async function POST(context: APIContext): Promise<Response> {
  const action = context.params['path'] ?? '';
  const body = (await context.request.json().catch(() => ({}))) as Record<string, any>;
  const cookie = readSessionCookie(context.request);

  if (action === 'submit' || action === 'session') body.host = requestHost(context.request);

  if (action === 'submit') {
    body.visitorId = readCookie(context.request, 'anid');
    body.locale = resolveCheckoutLocale({
      explicit: typeof body.locale === 'string' ? body.locale : null,
      acceptLanguage: context.request.headers.get('accept-language'),
    });
  }

  // Dependency assembly runs outside handleCheckoutRequest's try/catch. Letting it throw
  // returns an empty 500, which the shopper-side orchestrator can only render as its generic
  // fallback copy — a total checkout outage that looks like ordinary shopper friction.
  let surface: ReturnType<typeof makeStorefrontCheckout>;
  try {
    const requestInfo = action === 'submit' ? checkoutRequestInfo(context.request, clientAddressOf(context), body) : undefined;
    surface = makeStorefrontCheckout(storefrontCheckoutDepsFromLocals(context.locals, requestInfo));
  } catch (err) {
    logger.error('Checkout dependencies unavailable', { action, error: err });
    return new Response(
      JSON.stringify({
        error: 'checkout_unavailable',
        message: 'Checkout is temporarily unavailable. Please try again shortly.',
      }),
      { status: 503, headers: { 'content-type': 'application/json' } },
    );
  }

  // The bridge only needs the session id from the cookie, so it runs alongside submit instead of
  // after it; copying attribution for a submit that then fails is harmless.
  const anid = action === 'submit' ? readCookie(context.request, 'anid') : null;
  const bridged = anid && cookie
    ? surface.sessions.verifyCookieValue(cookie)
        .then((sessionId) => (sessionId ? bridgeAttribution(context, anid, sessionId) : undefined))
        .catch((err) => logger.warn('Attribution bridge failed', { error: err }))
    : undefined;
  const [result] = await Promise.all([handleCheckoutRequest(action, body, cookie, surface), bridged]);

  const headers = new Headers({ 'content-type': 'application/json' });
  if (result.setSessionCookie) {
    headers.append(
      'Set-Cookie',
      `${COOKIE}=${encodeURIComponent(result.setSessionCookie)}; Path=/; HttpOnly; Secure; SameSite=Lax`,
    );
  }
  return new Response(JSON.stringify(result.body), { status: result.status, headers });
}
