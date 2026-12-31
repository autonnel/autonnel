import { useEffect } from 'react';
import { translateCheckoutMessage } from '../../checkout-messages';
import type { BuyerBody } from './checkout-buyer-form';

export type StartRedirectResult = { ok: true; url: string } | { ok: false; error: string };

function isAbsoluteHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    const { protocol } = new URL(value);
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}

export async function startRedirectPayment(
  provider: string,
  lang: string,
  buyer?: BuyerBody,
  paymentFlow?: 'express',
): Promise<StartRedirectResult> {
  window.dispatchEvent(new CustomEvent('autonnel:paymentButtonClick', { detail: { provider: provider.toLowerCase() } }));
  // The orchestrator reports why the order could not start (e.g. unsupported currency) as an event.
  let dispatched: string | null = null;
  const onPaymentError = (event: Event) => {
    const message = (event as CustomEvent).detail?.message;
    if (typeof message === 'string' && message.trim()) dispatched = message;
  };
  window.addEventListener('autonnel:showPaymentError', onPaymentError);
  let ensured;
  try {
    const flowArgs: ['express'] | [] = paymentFlow ? [paymentFlow] : [];
    ensured = await window.Autonnel?.checkout?.ensureOrder?.(buyer, provider, ...flowArgs);
  } catch {
    ensured = null;
  } finally {
    window.removeEventListener('autonnel:showPaymentError', onPaymentError);
  }
  if (!isAbsoluteHttpUrl(ensured?.clientHandle)) {
    return { ok: false, error: translateCheckoutMessage(lang, dispatched, 'payment.couldNotStart') };
  }
  return { ok: true, url: ensured.clientHandle };
}

// A hosted-page URL is single use; a page restored from bfcache would offer the spent one again.
export function useReloadOnBfcacheRestore(): void {
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) window.location.reload();
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, []);
}
