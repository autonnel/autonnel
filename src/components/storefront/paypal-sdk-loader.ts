import { payPalSdkUrl } from './paypal-sdk-url';

interface PayPalSdkConfig {
  baseParams: string;
  currency: string;
}

declare global {
  interface Window {
    __PAYPAL_SDK_CONFIG__?: PayPalSdkConfig;
    __PAYPAL_SDK_READY__?: boolean;
    __PAYPAL_SDK_CURRENCY__?: string | null;
  }
}

const MAX_RETRIES = 3;
const RETRY_DELAY = 3000;

function loadPayPalSDK(baseParams: string, currency: string, attempt: number): void {
  window.dispatchEvent(
    new CustomEvent('paypal-sdk-status', {
      detail: { status: 'loading', attempt, maxRetries: MAX_RETRIES, currency },
    }),
  );

  const script = document.createElement('script');
  script.src = payPalSdkUrl(baseParams, currency);
  // paypal.com/sdk/js serves Access-Control-Allow-Origin:*, so anonymous CORS lets the
  // browser surface real SDK errors instead of an opaque "Script error." (see masked-error.ts).
  script.crossOrigin = 'anonymous';
  script.setAttribute('data-sdk-integration-source', 'button-factory');

  script.onload = function () {
    loading = false;
    window.__PAYPAL_SDK_READY__ = true;
    window.__PAYPAL_SDK_CURRENCY__ = currency;
    window.dispatchEvent(new Event('paypal-sdk-ready'));
  };

  script.onerror = function () {
    if (script.parentNode) {
      script.parentNode.removeChild(script);
    }
    if (attempt < MAX_RETRIES) {
      window.dispatchEvent(
        new CustomEvent('paypal-sdk-status', {
          detail: {
            status: 'retrying',
            attempt,
            maxRetries: MAX_RETRIES,
            nextIn: RETRY_DELAY,
            currency,
          },
        }),
      );
      setTimeout(function () {
        loadPayPalSDK(baseParams, currency, attempt + 1);
      }, RETRY_DELAY);
    } else {
      loading = false;
      window.dispatchEvent(
        new CustomEvent('autonnel:paymentSdkFailure', {
          detail: { provider: 'paypal', code: 'sdk_load_failed', reason: 'PayPal SDK script failed after ' + attempt + ' attempts (' + currency + ')' },
        }),
      );
      window.dispatchEvent(
        new CustomEvent('paypal-sdk-status', {
          detail: { status: 'failed', attempt, maxRetries: MAX_RETRIES, currency },
        }),
      );
    }
  };

  document.head.appendChild(script);
}

let loading = false;

function startLoad(): void {
  const config = window.__PAYPAL_SDK_CONFIG__;
  if (!config || loading || window.__PAYPAL_SDK_READY__) return;
  loading = true;
  loadPayPalSDK(config.baseParams, config.currency, 1);
}

export function initPayPalSdkLoader(): void {
  window.addEventListener('autonnel:paypalSdkRetry', startLoad);
  startLoad();
}
