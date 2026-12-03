export type AdLinkPlatform = 'meta' | 'tiktok' | 'google';

interface AdLinkPlatformSpec {
  id: AdLinkPlatform;
  label: string;
  params: ReadonlyArray<readonly [string, string]>;
}

// TikTok's macro names run against intuition: __AID__ is the ad group id and
// __CID__ the creative id. Do not "correct" them.
export const AD_LINK_PLATFORMS: ReadonlyArray<AdLinkPlatformSpec> = [
  {
    id: 'meta',
    label: 'Meta',
    params: [
      ['utm_source', 'facebook'],
      ['utm_campaign', '{{campaign.id}}'],
      ['campaign_id', '{{campaign.id}}'],
      ['adset_id', '{{adset.id}}'],
      ['ad_id', '{{ad.id}}'],
    ],
  },
  {
    id: 'tiktok',
    label: 'TikTok',
    params: [
      ['utm_source', 'tiktok'],
      ['utm_campaign', '__CAMPAIGN_ID__'],
      ['campaign_id', '__CAMPAIGN_ID__'],
      ['adset_id', '__AID__'],
      ['ad_id', '__CID__'],
    ],
  },
  {
    id: 'google',
    label: 'Google Ads',
    params: [
      ['utm_source', 'google'],
      ['utm_campaign', '{campaignid}'],
      ['campaign_id', '{campaignid}'],
      ['adset_id', '{adgroupid}'],
      ['ad_id', '{creative}'],
    ],
  },
];

// Macros are appended as raw text: URLSearchParams would percent-encode the braces
// and the platform would then substitute nothing. Params already on the URL win.
export function buildAdLink(url: string, platform: AdLinkPlatform): string {
  const spec = AD_LINK_PLATFORMS.find((p) => p.id === platform);
  if (!spec) return url;

  const hashIndex = url.indexOf('#');
  const base = hashIndex === -1 ? url : url.slice(0, hashIndex);
  const hash = hashIndex === -1 ? '' : url.slice(hashIndex);
  const queryIndex = base.indexOf('?');
  const existing = new URLSearchParams(queryIndex === -1 ? '' : base.slice(queryIndex + 1));

  const missing = spec.params.filter(([key]) => !existing.has(key));
  if (missing.length === 0) return url;

  const appended = missing.map(([key, value]) => `${key}=${value}`).join('&');
  const separator = queryIndex === -1 ? '?' : base.endsWith('?') || base.endsWith('&') ? '' : '&';
  return `${base}${separator}${appended}${hash}`;
}
