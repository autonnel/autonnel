export interface PayPalSdkSettings {
  clientId: string;
  merchantId?: string;
  currency: string;
  enableCardFields: boolean;
}

export function payPalSdkBaseParams(paypal: PayPalSdkSettings): string {
  return (
    `client-id=${paypal.clientId}&intent=capture` +
    (paypal.merchantId ? `&merchant-id=${paypal.merchantId}` : '') +
    (paypal.enableCardFields ? '&components=buttons,card-fields' : '')
  );
}

export function payPalSdkCurrency(paypal: PayPalSdkSettings): string {
  return paypal.currency || 'USD';
}

// Must stay byte-identical to the URL paypal-sdk-loader.ts injects, or the head preload is wasted.
export function payPalSdkUrl(baseParams: string, currency: string): string {
  return 'https://www.paypal.com/sdk/js?' + baseParams + '&currency=' + currency;
}
