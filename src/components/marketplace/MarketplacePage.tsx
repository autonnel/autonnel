import { useEffect, useState, type ReactNode } from 'react';
import { ExternalLink, Loader2 } from 'lucide-react';
import {
  fetchMarketplaceItems,
  getMarketplaceBrowseUrl,
  type MarketplaceItem,
  type MarketplaceItemKind,
} from '@/lib/marketplace/public-catalog';
import MarketplaceCard from './MarketplaceCard';

type State = { status: 'loading' } | { status: 'failed' } | { status: 'ready'; items: MarketplaceItem[] };

const GROUPS: Array<{ kind: MarketplaceItemKind; label: string }> = [
  { kind: 'plugin', label: 'Plugins' },
  { kind: 'template', label: 'Templates' },
];

export default function MarketplacePage() {
  const [state, setState] = useState<State>({ status: 'loading' });

  useEffect(() => {
    const controller = new AbortController();
    fetchMarketplaceItems(controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setState(result.ok ? { status: 'ready', items: result.items } : { status: 'failed' });
      })
      .catch(() => {
        if (!controller.signal.aborted) setState({ status: 'failed' });
      });
    return () => controller.abort();
  }, []);

  return (
    <div data-testid="marketplace-page">
      <div className="pb-6">
        <h1 className="text-[24px] font-semibold tracking-tight text-ds-ink">Marketplace</h1>
        <p className="text-[13px] text-ds-muted mt-1">Plugins and templates for Autonnel, sold on autonnel.com.</p>
      </div>
      <MarketplaceBody state={state} />
    </div>
  );
}

function MarketplaceBody({ state }: { state: State }) {
  if (state.status === 'loading') {
    return (
      <div className="flex items-center gap-2 text-[13px] text-ds-muted py-8">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        Loading marketplace...
      </div>
    );
  }

  if (state.status === 'failed') {
    return (
      <Notice>
        <div className="text-[14px] font-semibold text-ds-ink">Couldn't load the marketplace right now.</div>
        <a
          href={getMarketplaceBrowseUrl()}
          target="_blank"
          rel="noopener"
          className="inline-flex items-center gap-1.5 text-[13px] text-ds-accent no-underline hover:underline"
        >
          Browse on autonnel.com
          <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
        </a>
      </Notice>
    );
  }

  if (state.items.length === 0) {
    return (
      <Notice>
        <div className="text-[14px] font-semibold text-ds-ink">Nothing is listed yet.</div>
      </Notice>
    );
  }

  return (
    <div className="flex flex-col gap-8">
      {GROUPS.map(({ kind, label }) => {
        const items = state.items.filter((item) => item.kind === kind);
        if (items.length === 0) return null;
        return (
          <section key={kind} data-testid={`marketplace-group-${kind}`}>
            <h2 className="text-[15px] font-semibold text-ds-ink mb-3">
              {label} <span className="text-ds-muted font-normal text-[13px]">({items.length})</span>
            </h2>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4">
              {items.map((item) => (
                <MarketplaceCard key={item.slug} item={item} />
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function Notice({ children }: { children: ReactNode }) {
  return (
    <div className="bg-ds-card border border-ds-line rounded-[10px] shadow-[0_1px_2px_rgba(17,24,39,.04)] px-6 py-16 flex flex-col items-center text-center gap-3">
      {children}
    </div>
  );
}
