import React from 'react';
import { scaledFontSize } from '../../TextField';

export const PREVIEW_CHECKOUT_DISABLED = 'Checkout is disabled in preview';

// Admin preview renders the default domain's methods; checkout must never start there.
export function isCheckoutPreview(): boolean {
  return typeof window !== 'undefined' && window.__PAYMENT_CONFIG__?.previewMode === true;
}

export function PreviewCheckoutDisabled() {
  return (
    <button
      type="button"
      disabled
      style={{
        width: '100%', padding: '16px 24px', background: '#9ca3af', color: 'white',
        border: 'none', borderRadius: 10, fontSize: scaledFontSize(16), fontWeight: 600, cursor: 'not-allowed',
      }}
    >
      {PREVIEW_CHECKOUT_DISABLED}
    </button>
  );
}
