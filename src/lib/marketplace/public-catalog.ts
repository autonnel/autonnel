const DEFAULT_MARKETPLACE_BASE_URL = 'https://autonnel.com';
const FETCH_TIMEOUT_MS = 4000;

export type MarketplaceItemKind = 'plugin' | 'template';

export interface MarketplaceItem {
  slug: string;
  kind: MarketplaceItemKind;
  title: string;
  tagline: string | null;
  category: string | null;
  priceCents: number;
  currency: string;
  heroImage: string | null;
  npmPackage: string | null;
}

export type MarketplaceTemplatePack = MarketplaceItem;

export type MarketplaceItemsResult = { ok: true; items: MarketplaceItem[] } | { ok: false };

// Resolution order: process.env (SSR/Node + test seam) → PUBLIC_ var (Vite inlines
// it into the client bundle) → default. The server config key
// (ConfigKeys.MARKETPLACE_BASE_URL) documents the same default for SSR/SaaS.
function readBaseUrl(): string {
  const fromProcess =
    typeof process !== 'undefined' ? process.env?.MARKETPLACE_BASE_URL : undefined;
  const fromPublic =
    typeof import.meta !== 'undefined'
      ? (import.meta as ImportMeta).env?.PUBLIC_MARKETPLACE_BASE_URL
      : undefined;
  const fromEnv = fromProcess || fromPublic;
  const raw = typeof fromEnv === 'string' && fromEnv.trim() ? fromEnv.trim() : DEFAULT_MARKETPLACE_BASE_URL;
  return raw.replace(/\/+$/, '');
}

export function getMarketplaceCatalogUrl(): string {
  return readBaseUrl();
}

export function getMarketplaceProductUrl(slug: string): string {
  return `${getMarketplaceCatalogUrl()}/marketplace/${slug}`;
}

export function getMarketplaceBrowseUrl(): string {
  return `${getMarketplaceCatalogUrl()}/marketplace`;
}

function parseKind(raw: unknown): MarketplaceItemKind | null {
  if (raw === 'plugin') return 'plugin';
  if (raw === 'template' || raw === 'template-pack') return 'template';
  return null;
}

// The catalog serves site-relative image paths; resolve them against the catalog host, not the admin host.
function absoluteImageUrl(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw, `${getMarketplaceCatalogUrl()}/`);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

function toItem(raw: unknown): MarketplaceItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const kind = parseKind(r.kind);
  if (!kind || typeof r.slug !== 'string' || !r.slug || typeof r.title !== 'string') return null;
  const str = (v: unknown) => (typeof v === 'string' ? v : null);
  return {
    slug: r.slug,
    kind,
    title: r.title,
    tagline: str(r.tagline),
    category: str(r.category),
    priceCents: typeof r.priceCents === 'number' && Number.isFinite(r.priceCents) ? r.priceCents : 0,
    currency: str(r.currency) ?? 'USD',
    heroImage: absoluteImageUrl(str(r.heroImage)),
    npmPackage: str(r.npmPackage),
  };
}

// Called from the browser only: autonnel.com counts installs by the Referer of this request.
export async function fetchMarketplaceItems(signal?: AbortSignal): Promise<MarketplaceItemsResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', () => controller.abort(), { once: true });
  }

  try {
    const res = await fetch(`${getMarketplaceCatalogUrl()}/api/marketplace/items.json`, {
      signal: controller.signal,
      headers: { accept: 'application/json' },
    });
    if (!res.ok) return { ok: false };
    const body = (await res.json()) as { items?: unknown };
    if (!Array.isArray(body?.items)) return { ok: false };
    return {
      ok: true,
      items: body.items.map(toItem).filter((item): item is MarketplaceItem => item !== null),
    };
  } catch {
    return { ok: false };
  } finally {
    clearTimeout(timeout);
  }
}

// Fail-soft: the OSS builder never hard-breaks when autonnel.com is unreachable (offline development).
export async function fetchMarketplaceTemplatePacks(signal?: AbortSignal): Promise<MarketplaceTemplatePack[]> {
  const result = await fetchMarketplaceItems(signal);
  return result.ok ? result.items.filter((item) => item.kind === 'template') : [];
}
