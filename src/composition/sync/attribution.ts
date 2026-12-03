import { isUnexpandedAdMacro } from '@/modules/analytics/domain/value-objects';

export interface SyncAttribution {
  campaignId?: string;
  adsetId?: string;
  adId?: string;
  platform?: string;
}

// Stored platform names are aliases ('FACEBOOK', 'GOOGLE_ADS', 'BING_ADS'); the sync API speaks
// one lower-case vocabulary across orders, ad spend and ad objects.
export function syncPlatform(stored: string): string {
  const p = stored.toUpperCase().replace(/-/g, '_');
  if (p === 'META' || p === 'FACEBOOK') return 'meta';
  if (p === 'GOOGLE' || p === 'GOOGLE_ADS') return 'google';
  if (p === 'BING' || p === 'BING_ADS') return 'bing';
  if (p === 'TIKTOK') return 'tiktok';
  return stored.toLowerCase();
}

const SOURCE_PLATFORM: Record<string, string> = {
  facebook: 'meta', fb: 'meta', meta: 'meta', instagram: 'meta', ig: 'meta',
  tiktok: 'tiktok', google: 'google', bing: 'bing', microsoft: 'bing',
};

const CLICK_ID_PLATFORM: ReadonlyArray<[string, string]> = [
  ['fbclid', 'meta'], ['ttclid', 'tiktok'], ['gclid', 'google'], ['wbraid', 'google'], ['gbraid', 'google'], ['msclkid', 'bing'],
];

// The parameter names are the ones buildAdLink (src/lib/analytics/ad-link.ts) appends.
const ID_PARAMS: ReadonlyArray<[keyof SyncAttribution, string]> = [
  ['campaignId', 'campaign_id'], ['adsetId', 'adset_id'], ['adId', 'ad_id'],
];

export function adAttributionFromUrl(url: string | null | undefined): SyncAttribution | null {
  if (!url) return null;
  let params: URLSearchParams;
  try {
    params = new URL(url).searchParams;
  } catch {
    return null;
  }
  const out: SyncAttribution = {};
  for (const [field, param] of ID_PARAMS) {
    const value = params.get(param)?.trim();
    if (value && !isUnexpandedAdMacro(value)) out[field] = value;
  }
  if (Object.keys(out).length === 0) return null;
  const source = params.get('utm_source')?.trim().toLowerCase();
  const platform = (source && SOURCE_PLATFORM[source]) ?? CLICK_ID_PLATFORM.find(([p]) => params.has(p))?.[1];
  if (platform) out.platform = platform;
  return out;
}
