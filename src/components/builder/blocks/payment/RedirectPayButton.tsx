import React, { useEffect, useState } from 'react';
import { collectCheckoutBuyer } from './checkout-buyer-form';
import { useLanguage, useTranslation } from '../../LanguageContext';
import { scaledFontSize } from '../../TextField';
import { startRedirectPayment, useReloadOnBfcacheRestore } from './start-redirect-payment';

interface Props {
  provider: string;
  buttonColor: string;
  buttonText: string;
  onProcessingChange: (processing: boolean) => void;
}

export function RedirectPayButton({ provider, buttonColor, buttonText, onProcessingChange }: Props) {
  const t = useTranslation();
  const lang = useLanguage();
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get('payment_error') === '1') {
      setError(t('payment.notCompletedOrOtherCard'));
      url.searchParams.delete('payment_error');
      window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
    }
  }, []);

  useReloadOnBfcacheRestore();

  useEffect(() => {
    onProcessingChange(processing);
    window.dispatchEvent(new CustomEvent('autonnel:paymentProcessing', { detail: { active: processing } }));
  }, [processing, onProcessingChange]);

  const handleClick = async () => {
    if (processing) return;
    const collected = collectCheckoutBuyer(lang);
    if (!collected.ok) {
      window.dispatchEvent(new CustomEvent('autonnel:formValidationError', { detail: collected.fields.length ? { fields: collected.fields } : { invalidEmail: true } }));
      setError(collected.error);
      return;
    }
    setError(null);
    setProcessing(true);
    const started = await startRedirectPayment(provider, lang, collected.buyer);
    if (!started.ok) {
      setProcessing(false);
      setError(started.error);
      return;
    }
    window.location.href = started.url;
  };

  return (
    <div>
      {error && (
        <div style={{ padding: 12, background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 8, marginBottom: 16 }}>
          <p style={{ color: '#dc2626', fontSize: scaledFontSize(14) }}>{error}</p>
        </div>
      )}
      <button
        type="button"
        onClick={handleClick}
        disabled={processing}
        style={{
          width: '100%', padding: '16px 24px', background: processing ? '#9ca3af' : buttonColor, color: 'white',
          border: 'none', borderRadius: 10, fontSize: scaledFontSize(16), fontWeight: 600,
          cursor: processing ? 'not-allowed' : 'pointer',
        }}
      >
        {processing ? t('paypalCard.processing') : `🔒 ${buttonText}`}
      </button>
    </div>
  );
}

export default RedirectPayButton;
