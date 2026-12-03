import React from 'react';
import type { PaymentMethodType } from './types';
import type { RedirectProviderOption } from './checkout-buyer-form';
import { useTranslation } from '../../LanguageContext';
import { scaledFontSize } from '../../TextField';

export interface PaymentMethodTabsProps {
  paymentMethod: PaymentMethodType;
  onMethodChange: (method: PaymentMethodType) => void;
  showPayPal: boolean;
  showPayPalCard: boolean;
  showCreditCard?: boolean;
  redirectOptions?: RedirectProviderOption[];
  borderColor: string;
}

type BrandPath = { hue: string; outline: string };

const glyphPaths: ReadonlyArray<BrandPath> = [
  { hue: '#253B80', outline: 'M7.266 29.154l.523-3.322-1.165-.027H1.061L4.927 1.292a.316.316 0 0 1 .305-.258h9.38c3.114 0 5.263.648 6.385 1.927.526.6.861 1.227 1.023 1.917.17.724.173 1.589.007 2.644l-.012.077v.676l.526.298a3.69 3.69 0 0 1 1.065.812c.45.513.741 1.165.864 1.938.127.795.085 1.741-.123 2.812-.24 1.232-.628 2.305-1.152 3.183a6.547 6.547 0 0 1-1.825 2c-.696.494-1.523.869-2.458 1.109-.906.236-1.939.355-3.072.355h-.73a2.21 2.21 0 0 0-2.183 1.866l-.055.299-.924 5.855-.042.215c-.011.068-.03.102-.058.125a.155.155 0 0 1-.096.035H7.266z' },
  { hue: '#179BD7', outline: 'M23.048 7.667c-.028.179-.06.362-.096.55-1.237 6.351-5.469 8.545-10.874 8.545H9.326c-.661 0-1.218.48-1.321 1.132L6.596 26.83l-.399 2.533a.704.704 0 0 0 .695.814h4.881c.578 0 1.069-.42 1.16-.99l.048-.248.919-5.832.059-.32c.09-.572.582-.992 1.16-.992h.73c4.729 0 8.431-1.92 9.513-7.476.452-2.321.218-4.259-.978-5.622a4.667 4.667 0 0 0-1.336-1.03z' },
  { hue: '#222D65', outline: 'M21.754 7.151a9.757 9.757 0 0 0-1.203-.267 15.284 15.284 0 0 0-2.426-.177h-7.352a1.172 1.172 0 0 0-1.159.992L8.05 17.605l-.045.289a1.336 1.336 0 0 1 1.321-1.132h2.752c5.405 0 9.637-2.195 10.874-8.545.037-.188.068-.371.096-.55a6.594 6.594 0 0 0-1.294-.516z' },
];

const wordmarkPaths: ReadonlyArray<BrandPath> = [
  { hue: '#253B80', outline: 'M46.211 6.749h-6.839a.95.95 0 0 0-.939.802l-2.766 17.537a.57.57 0 0 0 .564.658h3.265a.95.95 0 0 0 .939-.803l.746-4.73a.95.95 0 0 1 .938-.803h2.165c4.505 0 7.105-2.18 7.784-6.5.306-1.89.013-3.375-.872-4.415-.972-1.142-2.696-1.746-4.985-1.746zM47 13.154c-.374 2.454-2.249 2.454-4.062 2.454h-1.032l.724-4.583a.57.57 0 0 1 .563-.481h.473c1.235 0 2.4 0 3.002.704.359.42.469 1.044.332 1.906zM66.654 13.075h-3.275a.57.57 0 0 0-.563.481l-.145.916-.23-.332c-.709-1.029-2.289-1.373-3.868-1.373-3.619 0-6.71 2.741-7.312 6.586-.313 1.918.132 3.752 1.22 5.031.998 1.176 2.426 1.666 4.125 1.666 2.916 0 4.533-1.875 4.533-1.875l-.146.91a.57.57 0 0 0 .562.66h2.95a.95.95 0 0 0 .939-.803l1.77-11.209a.568.568 0 0 0-.56-.658zm-4.565 6.374c-.316 1.871-1.801 3.127-3.695 3.127-.951 0-1.711-.305-2.199-.883-.484-.574-.668-1.391-.514-2.301.295-1.855 1.805-3.152 3.67-3.152.93 0 1.686.309 2.184.892.499.589.697 1.411.554 2.317zM84.096 13.075h-3.291a.954.954 0 0 0-.787.417l-4.539 6.686-1.924-6.425a.953.953 0 0 0-.912-.678h-3.234a.57.57 0 0 0-.541.754l3.625 10.638-3.408 4.811a.57.57 0 0 0 .465.9h3.287a.949.949 0 0 0 .781-.408l10.946-15.8a.57.57 0 0 0-.468-.895z' },
  { hue: '#179BD7', outline: 'M94.992 6.749h-6.84a.95.95 0 0 0-.938.802l-2.766 17.537a.569.569 0 0 0 .562.658h3.51a.665.665 0 0 0 .656-.562l.785-4.971a.95.95 0 0 1 .938-.803h2.164c4.506 0 7.105-2.18 7.785-6.5.307-1.89.012-3.375-.873-4.415-.971-1.142-2.694-1.746-4.983-1.746zm.789 6.405c-.373 2.454-2.248 2.454-4.062 2.454h-1.031l.725-4.583a.568.568 0 0 1 .562-.481h.473c1.234 0 2.4 0 3.002.704.359.42.468 1.044.331 1.906zM115.434 13.075h-3.273a.567.567 0 0 0-.562.481l-.145.916-.23-.332c-.709-1.029-2.289-1.373-3.867-1.373-3.619 0-6.709 2.741-7.311 6.586-.312 1.918.131 3.752 1.219 5.031 1 1.176 2.426 1.666 4.125 1.666 2.916 0 4.533-1.875 4.533-1.875l-.146.91a.57.57 0 0 0 .564.66h2.949a.95.95 0 0 0 .938-.803l1.771-11.209a.571.571 0 0 0-.565-.658zm-4.565 6.374c-.314 1.871-1.801 3.127-3.695 3.127-.949 0-1.711-.305-2.199-.883-.484-.574-.666-1.391-.514-2.301.297-1.855 1.805-3.152 3.67-3.152.93 0 1.686.309 2.184.892.501.589.699 1.411.554 2.317zM119.295 7.23l-2.807 17.858a.569.569 0 0 0 .562.658h2.822a.949.949 0 0 0 .939-.803l2.768-17.536a.57.57 0 0 0-.562-.658h-3.16a.571.571 0 0 0-.562.481z' },
  ...glyphPaths,
];

function renderBrandSvg(box: string, w: number, h: number, segments: ReadonlyArray<BrandPath>) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={w} height={h} viewBox={box}>
      {segments.map((seg, i) => (
        <path key={i} fill={seg.hue} d={seg.outline}></path>
      ))}
    </svg>
  );
}

const Wordmark = () => renderBrandSvg('0 0 124 33', 60, 16, wordmarkPaths);
const Glyph = () => renderBrandSvg('0 0 25 33', 16, 18, glyphPaths);

type TabId = PaymentMethodType;
type BuiltInTabId = 'paypal' | 'paypal-card' | 'card';

const cardFaceSize = 16;

const pluginSwatch = { line: '#0f172a', tint: 'rgba(15, 23, 42, 0.08)' };

const swatches: Record<BuiltInTabId, { line: string; tint: string }> = {
  paypal: { line: '#0070ba', tint: 'rgba(0, 112, 186, 0.1)' },
  'paypal-card': { line: '#142c8e', tint: 'rgba(20, 44, 142, 0.1)' },
  card: { line: '#635bff', tint: 'rgba(99, 91, 255, 0.1)' },
};

function buildChips(t: ReturnType<typeof useTranslation>) {
  const cardLabel = t('paymentTabs.card');
  return {
    paypal: <Wordmark />,
    'paypal-card': (
      <>
        <Glyph />
        {cardLabel}
      </>
    ),
    card: (
      <>
        <span style={{ fontSize: scaledFontSize(cardFaceSize) }}>💳</span>
        {cardLabel}
      </>
    ),
  } satisfies Record<BuiltInTabId, React.ReactNode>;
}

function chipStyle(active: boolean, id: TabId, idle: string): React.CSSProperties {
  const { line, tint } = swatches[id as BuiltInTabId] ?? pluginSwatch;
  return {
    flex: 1,
    minWidth: 120,
    padding: '12px 16px',
    borderRadius: 10,
    border: `2px solid ${active ? line : idle}`,
    background: active ? tint : 'white',
    cursor: 'pointer',
    fontSize: scaledFontSize(13),
    fontWeight: 600,
    color: active ? line : '#6b7280',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    transition: 'all 0.2s',
  };
}

const rowStyle: React.CSSProperties = {
  display: 'flex',
  gap: 8,
  marginBottom: 24,
  flexWrap: 'wrap',
};

export function PaymentMethodTabs({
  paymentMethod,
  onMethodChange,
  showPayPal,
  showPayPalCard,
  showCreditCard = false,
  redirectOptions = [],
  borderColor,
}: PaymentMethodTabsProps) {
  const t = useTranslation();

  const visibility: Record<BuiltInTabId, boolean> = {
    paypal: showPayPal,
    'paypal-card': showPayPalCard,
    card: showCreditCard,
  };

  const builtIn: BuiltInTabId[] = ['paypal', 'paypal-card', 'card'];
  const shown: TabId[] = [
    ...builtIn.filter((id) => visibility[id]),
    ...redirectOptions.map((option) => option.method),
  ];

  if (shown.length < 2) {
    return null;
  }

  const chips = buildChips(t);

  return (
    <div style={rowStyle}>
      {shown.map((id) => (
        <button
          key={id}
          type="button"
          onClick={() => onMethodChange(id)}
          style={chipStyle(paymentMethod === id, id, borderColor)}
        >
          {chips[id as BuiltInTabId] ?? (
            <>{redirectOptions.find((option) => option.method === id)?.icon ?? '💳'} {redirectOptions.find((option) => option.method === id)?.label}</>
          )}
        </button>
      ))}
    </div>
  );
}

export default PaymentMethodTabs;
