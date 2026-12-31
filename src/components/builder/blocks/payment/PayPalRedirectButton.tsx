import React, { useEffect, useState } from 'react';
import { useLanguage, useTranslation } from '../../LanguageContext';
import { scaledFontSize } from '../../TextField';
import { startRedirectPayment, useReloadOnBfcacheRestore } from './start-redirect-payment';

export type PayPalButtonColor = 'gold' | 'blue' | 'silver' | 'white' | 'black';

const COLORS: Record<PayPalButtonColor, { background: string; border: string; pay: string; pal: string }> = {
  gold: { background: '#FFC439', border: '#FFC439', pay: '#003087', pal: '#009CDE' },
  blue: { background: '#0070BA', border: '#0070BA', pay: '#FFFFFF', pal: '#FFFFFF' },
  silver: { background: '#EEEEEE', border: '#EEEEEE', pay: '#003087', pal: '#009CDE' },
  white: { background: '#FFFFFF', border: '#555555', pay: '#003087', pal: '#009CDE' },
  black: { background: '#2C2E2F', border: '#2C2E2F', pay: '#FFFFFF', pal: '#FFFFFF' },
};

interface Props {
  provider: string;
  color: PayPalButtonColor;
  height: number;
  pill: boolean;
}

// Express checkout for a provider that hosts PayPal on its own site: no PayPal SDK on this page,
// the buyer leaves without contact details and PayPal collects them.
export function PayPalRedirectButton({ provider, color, height, pill }: Props) {
  const t = useTranslation();
  const lang = useLanguage();
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const palette = COLORS[color] ?? COLORS.gold;

  useReloadOnBfcacheRestore();

  useEffect(() => {
    window.dispatchEvent(new CustomEvent('autonnel:paymentProcessing', { detail: { active: processing } }));
  }, [processing]);

  const handleClick = async () => {
    if (processing) return;
    setError(null);
    setProcessing(true);
    const started = await startRedirectPayment(provider, lang, undefined, 'express');
    if (!started.ok) {
      setProcessing(false);
      setError(started.error);
      return;
    }
    window.location.href = started.url;
  };

  return (
    <div>
      <button
        type="button"
        aria-label="PayPal"
        onClick={handleClick}
        disabled={processing}
        style={{
          width: '100%', height, display: 'flex', alignItems: 'center', justifyContent: 'center',
          background: palette.background, border: `1px solid ${palette.border}`, borderRadius: pill ? height / 2 : 4,
          cursor: processing ? 'not-allowed' : 'pointer', opacity: processing ? 0.7 : 1,
          fontFamily: 'Verdana, Arial, sans-serif', fontStyle: 'italic', fontWeight: 700, fontSize: Math.round(height * 0.45),
        }}
      >
        {processing ? (
          <span style={{ color: palette.pay, fontStyle: 'normal', fontWeight: 600, fontSize: scaledFontSize(14) }}>{t('paypalCard.processing')}</span>
        ) : (
          <>
            <span style={{ color: palette.pay }}>Pay</span>
            <span style={{ color: palette.pal }}>Pal</span>
          </>
        )}
      </button>
      {error && <p style={{ color: '#dc2626', fontSize: scaledFontSize(13), marginTop: 8, textAlign: 'center' }}>{error}</p>}
    </div>
  );
}

export default PayPalRedirectButton;
