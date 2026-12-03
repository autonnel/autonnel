import { createLogger } from '@/lib/logger';
import { validateCheckoutRequest } from './checkout-request-validation';
import { SubtotalBelowMinimumError } from '../domain/services/coupon-evaluation-service';

const logger = createLogger('CheckoutApi');

export interface CheckoutHttpResult {
  status: number;
  body: Record<string, unknown>;
  setSessionCookie?: string;
}

type Surface = ReturnType<typeof import('@/composition/make-storefront-checkout').makeStorefrontCheckout>;

const REQUIRES_SESSION = new Set(['cart', 'coupon', 'submit', 'upsell', 'advance']);

export async function handleCheckoutRequest(
  action: string,
  body: Record<string, any>,
  cookie: string | null,
  surface: Surface,
): Promise<CheckoutHttpResult> {
  let sessionId: string | null = null;
  if (REQUIRES_SESSION.has(action)) {
    sessionId = cookie ? await surface.sessions.verifyCookieValue(cookie) : null;
    if (!sessionId) return { status: 401, body: { error: 'invalid_session' } };
  }

  const invalidRequest = validateCheckoutRequest(action, body);
  if (invalidRequest) return { status: 400, body: { ...invalidRequest } };

  try {
    switch (action) {
      case 'session': {
        const session = await surface.startSession.execute(body.stepSlug, String(body.host ?? ''));
        return { status: 200, body: { sessionId: session.sessionId, currentStep: session.currentStep.value }, setSessionCookie: await surface.sessions.signCookieValue(session.sessionId) };
      }
      case 'cart':
        await surface.addToCart.execute(sessionId!, { variantExternalId: body.variantExternalId, quantity: body.quantity, replace: body.replace === true });
        return { status: 200, body: { ok: true } };
      case 'coupon':
        return { status: 200, body: await surface.applyCoupon.execute(sessionId!, body.code) };
      case 'submit': {
        const result = await surface.submitCheckout.execute({ sessionId: sessionId!, buyer: body.buyer, captureMethod: body.captureMethod, visitorId: body.visitorId ?? null, provider: body.provider, locale: body.locale ?? null, host: body.host ?? null });
        return { status: 200, body: { ...(result as object), sessionId } };
      }
      case 'upsell':
        return { status: 200, body: await surface.oneClickUpsell.execute(sessionId!, { variantExternalId: body.variantExternalId, quantity: body.quantity }) };
      case 'advance':
        return { status: 200, body: { nextStep: await surface.advanceStep.execute(sessionId!, body.outcome) } };
      default:
        return { status: 400, body: { error: 'unknown_action' } };
    }
  } catch (err) {
    logger.warn('Checkout action failed', { action, error: err });
    // Matched by name: the payments module owns the error class.
    if ((err as Error)?.name === 'NoPaymentAccountError') {
      const message = (err as Error).message;
      return { status: 409, body: { error: message, message } };
    }
    if ((err as Error)?.name === 'CheckoutBlockedError') {
      const blocked = err as Error & { code: string; buyerMessage: string | null; previousOrderUrl: string | null };
      return { status: 409, body: { error: blocked.code, message: blocked.buyerMessage ?? blocked.code, previousOrderUrl: blocked.previousOrderUrl } };
    }
    const minOrder = err instanceof SubtotalBelowMinimumError ? { minOrder: err.minOrder } : {};
    return { status: 422, body: { error: 'checkout_failed', message: (err as Error).message, ...minOrder } };
  }
}
