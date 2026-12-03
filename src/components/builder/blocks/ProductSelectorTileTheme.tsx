import React from 'react';
import type { SelectedItem } from './product-selection-types';
import { formatPrice } from './ProductSelectionModal';
import { useLanguage } from '../LanguageContext';
import { t } from '../translations';
import { scaledFontSize } from '../TextField';
import { anyItemHasBadge, resolveItemBadge, type BadgeDefaults } from './badge-utils';

export interface TileThemeProps {
  items: SelectedItem[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  currency: string;
  accentColor: string;
  badgeDefaults: BadgeDefaults;
  borderColor: string;
  borderRadius: number;
}

const GRID_CLASS = 'old-product-tile-grid';
const ITEM_CLASS = 'old-product-tile-item';
const RESPONSIVE_CSS = [
  `@container (max-width: 480px){.${GRID_CLASS}{gap:8px !important;}.${ITEM_CLASS} img{max-width:64px !important;max-height:64px !important;}}`,
  `@container (max-width: 240px){.${GRID_CLASS}{grid-template-columns:1fr !important;}}`,
].join('');

const RIBBON_HEIGHT = 28;

const ribbonStyle: React.CSSProperties = {
  padding: '6px 8px',
  fontSize: scaledFontSize(12),
  fontWeight: 700,
  textTransform: 'uppercase',
  letterSpacing: '0.5px',
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  minHeight: RIBBON_HEIGHT,
  boxSizing: 'border-box',
};

const sx = {
  card: (active: boolean, accent: string, line: string, radius: number): React.CSSProperties => ({
    position: 'relative',
    borderRadius: radius,
    border: `2px solid ${active ? accent : line}`,
    background: active ? `color-mix(in srgb, ${accent} 8%, #ffffff)` : '#ffffff',
    cursor: 'pointer',
    transition: 'all 0.2s',
    textAlign: 'center',
    overflow: 'hidden',
    display: 'flex',
    flexDirection: 'column',
  }),
  body: { padding: 12, flex: 1, display: 'flex', flexDirection: 'column' } as React.CSSProperties,
  media: {
    width: 80,
    height: 80,
    margin: '0 auto 8px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  } as React.CSSProperties,
  thumb: { maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' } as React.CSSProperties,
  title: { fontSize: scaledFontSize(14), fontWeight: 600, color: '#1a1a1a', marginBottom: 4 } as React.CSSProperties,
  variant: { fontSize: scaledFontSize(12), color: '#6b7280', marginBottom: 8 } as React.CSSProperties,
  price: (accent: string): React.CSSProperties => ({ fontSize: scaledFontSize(18), fontWeight: 700, color: accent }),
  was: { fontSize: scaledFontSize(13), color: '#9ca3af', textDecoration: 'line-through' } as React.CSSProperties,
  check: (accent: string, top: number): React.CSSProperties => ({
    position: 'absolute',
    top,
    right: 8,
    width: 20,
    height: 20,
    borderRadius: '50%',
    background: accent,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  }),
};

type TileProps = Omit<TileThemeProps, 'items' | 'selectedId'> & {
  item: SelectedItem;
  isSelected: boolean;
  reserveRibbon: boolean;
};

function ProductTile({ item, isSelected, reserveRibbon, onSelect, currency, accentColor, badgeDefaults, borderColor, borderRadius }: TileProps) {
  const language = useLanguage();
  const ribbon = resolveItemBadge(item, badgeDefaults);
  const reduced = Boolean(item.comparePrice && item.comparePrice > item.price);

  return (
    <div onClick={() => onSelect(item.id)} style={sx.card(isSelected, accentColor, borderColor, borderRadius)} className={ITEM_CLASS}>
      {ribbon ? (
        <div style={{ ...ribbonStyle, ...ribbon.textStyle, background: ribbon.backgroundColor }}>{ribbon.label}</div>
      ) : (
        reserveRibbon && <div style={{ ...ribbonStyle, visibility: 'hidden' }} aria-hidden="true" />
      )}

      <div style={sx.body}>
        {item.thumbnail && (
          <div style={sx.media}>
            <img src={item.thumbnail} alt={item.productName} style={sx.thumb} />
          </div>
        )}
        <div style={sx.title}>{item.productName}</div>
        {item.variantName && <div style={sx.variant}>{item.variantName}</div>}
        <div style={sx.price(accentColor)}>{formatPrice(item.price, currency, language)}</div>
        {reduced && (
          <div style={sx.was}>
            {t(language, 'productSelector.originalPrice', { price: formatPrice(item.comparePrice!, currency, language) })}
          </div>
        )}
      </div>

      {isSelected && (
        <div style={sx.check(accentColor, reserveRibbon ? RIBBON_HEIGHT + 8 : 8)}>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="3">
            <polyline points="20 6 9 17 4 12" />
          </svg>
        </div>
      )}
    </div>
  );
}

export function ProductSelectorTileTheme(props: TileThemeProps) {
  const { items, selectedId, ...rest } = props;
  const reserveRibbon = anyItemHasBadge(items, props.badgeDefaults);
  const columns = items.length === 1 ? '1fr' : 'repeat(2, 1fr)';

  return (
    <div style={{ containerType: 'inline-size' } as React.CSSProperties}>
      <div className={GRID_CLASS} style={{ display: 'grid', gridTemplateColumns: columns, gap: 12 }}>
        {items.map((entry) => (
          <ProductTile key={entry.id} {...rest} item={entry} isSelected={entry.id === selectedId} reserveRibbon={reserveRibbon} />
        ))}
      </div>
      <style>{RESPONSIVE_CSS}</style>
    </div>
  );
}

export default ProductSelectorTileTheme;
