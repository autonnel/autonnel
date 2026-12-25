import { ExternalLink, LayoutTemplate, Puzzle } from 'lucide-react';
import { getMarketplaceProductUrl, type MarketplaceItem } from '@/lib/marketplace/public-catalog';

export function formatMarketplacePrice(cents: number): string {
  const dollars = cents / 100;
  return `$${Number.isInteger(dollars) ? dollars.toFixed(0) : dollars.toFixed(2)}`;
}

export default function MarketplaceCard({ item }: { item: MarketplaceItem }) {
  const Placeholder = item.kind === 'plugin' ? Puzzle : LayoutTemplate;
  return (
    <button
      type="button"
      data-testid="marketplace-card"
      data-slug={item.slug}
      onClick={() => window.open(getMarketplaceProductUrl(item.slug), '_blank', 'noopener')}
      className="group rounded-[10px] border border-ds-line bg-ds-card transition-all cursor-pointer overflow-hidden text-left hover:border-ds-slate"
    >
      <div className="aspect-[4/5] bg-ds-surface2 flex items-center justify-center overflow-hidden relative">
        {item.heroImage ? (
          <img src={item.heroImage} alt={item.title} className="w-full h-full object-cover object-top" loading="lazy" />
        ) : (
          <Placeholder className="w-10 h-10 text-ds-faint" aria-hidden="true" />
        )}
        <span className="absolute top-1.5 right-1.5 inline-flex items-center justify-center w-5 h-5 rounded-[6px] bg-ds-card/90 text-ds-slate opacity-0 group-hover:opacity-100 transition-opacity">
          <ExternalLink className="w-3 h-3" aria-hidden="true" />
        </span>
      </div>
      <div className="p-2.5">
        <div className="flex items-center justify-between gap-1.5">
          <div className="text-[12.5px] font-medium text-ds-ink line-clamp-1">{item.title}</div>
          <div className="text-[12px] font-semibold text-ds-ink shrink-0">{formatMarketplacePrice(item.priceCents)}</div>
        </div>
        {item.tagline && <div className="text-[11.5px] text-ds-muted mt-0.5 line-clamp-2">{item.tagline}</div>}
      </div>
    </button>
  );
}
