import { useEffect, useState } from 'react';
import { Store, Loader2 } from 'lucide-react';
import { fetchMarketplaceTemplatePacks, type MarketplaceTemplatePack } from '@/lib/marketplace/public-catalog';
import { IS_OVERLAY } from '@/lib/dashboard/overlay';
import MarketplaceCard from '@/components/marketplace/MarketplaceCard';
import { MARKETPLACE_SECTION_META } from './shared';

export default function MarketplaceSection() {
  if (IS_OVERLAY) return null;
  return <MarketplaceTemplatePacks />;
}

function MarketplaceTemplatePacks() {
  const [packs, setPacks] = useState<MarketplaceTemplatePack[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const controller = new AbortController();
    fetchMarketplaceTemplatePacks(controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setPacks(result);
      })
      .catch(() => {})
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, []);

  // Silent-hide when offline / empty so OSS page creation never depends on the network.
  if (!loading && packs.length === 0) return null;

  return (
    <div data-testid="marketplace-section" className="mb-6 last:mb-0">
      <div className="sticky top-0 bg-ds-card z-10 pb-2 border-b border-ds-line mb-3">
        <div className="flex items-center gap-2">
          <Store className="h-4 w-4 text-ds-slate" aria-hidden="true" />
          <h3 className="text-[13px] font-semibold text-ds-ink">{MARKETPLACE_SECTION_META.title}</h3>
          <span className="inline-flex items-center rounded-full bg-ds-surface2 text-ds-slate text-[10px] font-semibold uppercase tracking-wide px-2 py-0.5">
            Premium
          </span>
          {!loading && <span className="text-ds-muted font-normal text-[12px]">({packs.length})</span>}
        </div>
        <p className="text-[11.5px] text-ds-muted mt-0.5">{MARKETPLACE_SECTION_META.subtitle}</p>
      </div>

      {loading ? (
        <div className="flex items-center gap-2 text-[12px] text-ds-muted py-4">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          Loading marketplace...
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
          {packs.map((pack) => (
            <MarketplaceCard key={pack.slug} item={pack} />
          ))}
        </div>
      )}
    </div>
  );
}
