import type {
  AdCountryInsightRow,
  AdHourlyInsightRow,
  AdInsightRow,
  AdInsightsFetchInput,
  AdInsightsPort,
  CreativeContent,
} from '../../../application/ports/outbound';
import { createLogger } from '@/lib/logger';
import { metaCapability } from './capability';
import { metaCreativeLink, parseMetaCreative } from './creative-content';

type FetchLike = typeof fetch;

const GRAPH = `https://graph.facebook.com/${metaCapability.apiVersion}`;
const DEFAULT_MAX_PAGES = 20;
const BREAKDOWN_MAX_PAGES = 40;
const logger = createLogger('MetaInsights');

// link_destination_url is NOT a field on adcreative. Requesting it makes Meta reject the whole
// call with "(#100) Tried accessing nonexisting field", which failed the entire sync for any
// account that actually had ads. The link lives inside object_story_spec.
const LINK_ONLY_ADS_FIELDS = 'id,creative{object_story_spec,effective_object_story_id}';
const LINK_ONLY_ADS_LIMIT = 500;
// Thumbnail size goes on the creative field itself: top-level thumbnail_width/height are ignored
// for the nested edge and Meta returns 64x64.
const EXPANDED_ADS_FIELDS =
  'id,creative.thumbnail_width(320).thumbnail_height(320){id,object_story_spec,effective_object_story_id,object_type,thumbnail_url,image_url,title,body,video_id,asset_feed_spec},adset{promoted_object}';
// Creative fields make responses large; 500 per page triggers Meta's "reduce the amount of data" errors.
const EXPANDED_ADS_LIMIT = 200;

interface AdDetail {
  link: string | null;
  creative?: CreativeContent;
  conversionPixelId?: string | null;
}

class AdsRequestError extends Error {
  constructor(readonly status: number) {
    super(`META ads ${status}`);
  }
}

// null/undefined mean the field is legitimately absent (falls back to 0 without comment). A
// present but non-numeric value is a malformed upstream field: log it and default to 0 rather
// than throw, so one bad field does not lose the whole account's sync.
function toMinor(value: unknown, field: string): number {
  if (value === null || value === undefined) return 0;
  const n = Number(value);
  if (!Number.isFinite(n)) {
    logger.warn('Meta insight field did not parse to a number, defaulting to 0', { field, value });
    return 0;
  }
  return Math.round(n * 100);
}

function toInt(value: unknown, field: string): number {
  if (value === null || value === undefined) return 0;
  const n = Number(value);
  if (!Number.isFinite(n)) {
    logger.warn('Meta insight field did not parse to a number, defaulting to 0', { field, value });
    return 0;
  }
  return Math.trunc(n);
}

// account_currency is an account-level property Meta duplicates onto every insight row; a missing
// value is a malformed upstream response, not a legitimately currency-less account. Never default
// it to USD: the reconciliation UI groups by currency and must not sum across currencies (same
// rule TikTok's adapter enforces for the accounts whose report rows carry no currency at all).
function requireCurrency(value: unknown, adId: unknown): string {
  if (typeof value === 'string' && value.length > 0) return value;
  throw new Error(`META insights row for ad ${adId} has no account_currency; refusing to guess`);
}

// Meta labels the hour as "05:00:00 - 05:59:59"; the start hour identifies the bucket.
function parseHour(value: unknown): number {
  const m = /^\s*(\d{1,2}):\d{2}(?::\d{2})?\s*(am|pm)?/i.exec(String(value ?? ''));
  if (!m) throw new Error(`META hourly row has unparseable hour ${JSON.stringify(value)}`);
  let hour = Number(m[1]);
  const meridiem = m[2]?.toLowerCase();
  if (meridiem === 'pm' && hour < 12) hour += 12;
  if (meridiem === 'am' && hour === 12) hour = 0;
  if (hour > 23) throw new Error(`META hourly row has out-of-range hour ${hour}`);
  return hour;
}

function normalizeCountry(value: unknown): string {
  const code = String(value ?? '').trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) ? code : 'ZZ';
}

function actionValue(list: unknown, type: string): number | null {
  if (!Array.isArray(list)) return null;
  const hit = list.find((a: any) => a?.action_type === type);
  if (!hit) return null;
  const n = Number(hit.value);
  return Number.isFinite(n) ? n : null;
}

export class MetaInsightsAdapter implements AdInsightsPort {
  readonly platform = 'META';

  constructor(
    // Arrow, not a bare `fetch` reference: called as `this.fetchImpl(...)` a bare reference
    // rebinds `this` and Workers throws "Illegal invocation".
    private readonly fetchImpl: FetchLike = (input, init) => fetch(input, init),
    private readonly maxPages: number = DEFAULT_MAX_PAGES,
  ) {}

  async fetchAdInsights(input: AdInsightsFetchInput): Promise<{ rows: AdInsightRow[]; truncated: boolean }> {
    const { rows: insightRows, truncated: insightsTruncated } = await this.fetchInsightPages(input);
    const adIds = [...new Set(insightRows.map((r) => r.externalAdId))];
    // Ad-details pagination cap must feed into the same flag: a truncated /ads join
    // silently strips destinationUrl off rows past the cap, which is the exact
    // "unattributed spend" failure mode this adapter exists to avoid.
    const { byAdId, truncated: adsTruncated } = await this.fetchAdDetails(input, adIds);
    return {
      rows: insightRows.map((r) => {
        const detail = byAdId.get(r.externalAdId);
        const row: AdInsightRow = { ...r, destinationUrl: detail?.link ?? null };
        if (detail?.creative) row.creative = detail.creative;
        if (detail?.conversionPixelId) row.conversionPixelId = detail.conversionPixelId;
        return row;
      }),
      truncated: insightsTruncated || adsTruncated,
    };
  }

  async fetchAccountTimezone(input: { accessToken: string; externalAccountId: string }): Promise<string | null> {
    const q = new URLSearchParams({ fields: 'timezone_name', access_token: input.accessToken });
    const res = await this.fetchImpl(`${GRAPH}/${input.externalAccountId}?${q.toString()}`);
    if (!res.ok) return null;
    const json = (await res.json()) as { timezone_name?: string };
    return json.timezone_name ?? null;
  }

  private async fetchInsightPages(
    input: AdInsightsFetchInput,
  ): Promise<{ rows: Omit<AdInsightRow, 'destinationUrl'>[]; truncated: boolean }> {
    const q = new URLSearchParams({
      level: 'ad',
      // Without time_increment the whole window collapses into a single aggregate row and the
      // per-day storage contract cannot be satisfied.
      time_increment: '1',
      time_range: JSON.stringify({ since: input.start, until: input.end }),
      fields: [
        'ad_id',
        'ad_name',
        'campaign_id',
        'campaign_name',
        'adset_id',
        'adset_name',
        'spend',
        'impressions',
        'clicks',
        'inline_link_clicks',
        'account_currency',
        'actions',
        'action_values',
      ].join(','),
      limit: '500',
      access_token: input.accessToken,
    });

    return this.pageThrough(`${GRAPH}/${input.externalAccountId}/insights?${q.toString()}`, this.maxPages, (d) => ({
      externalAdId: String(d.ad_id),
      name: String(d.ad_name ?? ''),
      status: 'UNKNOWN',
      campaignExternalId: d.campaign_id ? String(d.campaign_id) : null,
      campaignName: d.campaign_name ? String(d.campaign_name) : null,
      adsetExternalId: d.adset_id ? String(d.adset_id) : null,
      adsetName: d.adset_name ? String(d.adset_name) : null,
      date: String(d.date_start),
      currency: requireCurrency(d.account_currency, d.ad_id),
      spendMinor: toMinor(d.spend, 'spend'),
      impressions: toInt(d.impressions, 'impressions'),
      clicks: toInt(d.clicks, 'clicks'),
      linkClicks: d.inline_link_clicks == null ? null : toInt(d.inline_link_clicks, 'inline_link_clicks'),
      conversions: actionValue(d.actions, 'purchase') ?? 0,
      // Meta reports the same checkout start under several aliases (offsite_conversion.
      // fb_pixel_initiate_checkout, onsite_web_initiate_checkout, omni_initiated_checkout);
      // `initiate_checkout` is the deduplicated omni-channel total, so read only that one --
      // summing the aliases multiplies a single checkout by four.
      initiateCheckout: actionValue(d.actions, 'initiate_checkout'),
      conversionValueMinor: (() => {
        const v = actionValue(d.action_values, 'purchase');
        return v == null ? null : Math.round(v * 100);
      })(),
    }));
  }

  async fetchHourlyInsights(input: AdInsightsFetchInput): Promise<{ rows: AdHourlyInsightRow[]; truncated: boolean }> {
    const q = this.breakdownQuery(input, 'hourly_stats_aggregated_by_advertiser_time_zone');
    return this.pageThrough(`${GRAPH}/${input.externalAccountId}/insights?${q.toString()}`, BREAKDOWN_MAX_PAGES, (d) => ({
      externalAdId: String(d.ad_id),
      date: String(d.date_start),
      hour: parseHour(d.hourly_stats_aggregated_by_advertiser_time_zone),
      ...this.metricColumns(d),
    }));
  }

  async fetchCountryInsights(input: AdInsightsFetchInput): Promise<{ rows: AdCountryInsightRow[]; truncated: boolean }> {
    const q = this.breakdownQuery(input, 'country');
    return this.pageThrough(`${GRAPH}/${input.externalAccountId}/insights?${q.toString()}`, BREAKDOWN_MAX_PAGES, (d) => ({
      externalAdId: String(d.ad_id),
      date: String(d.date_start),
      country: normalizeCountry(d.country),
      ...this.metricColumns(d),
    }));
  }

  private breakdownQuery(input: AdInsightsFetchInput, breakdown: string): URLSearchParams {
    return new URLSearchParams({
      level: 'ad',
      time_increment: '1',
      time_range: JSON.stringify({ since: input.start, until: input.end }),
      breakdowns: breakdown,
      fields: 'ad_id,spend,impressions,clicks,inline_link_clicks,account_currency',
      limit: '500',
      access_token: input.accessToken,
    });
  }

  private metricColumns(d: any) {
    return {
      currency: requireCurrency(d.account_currency, d.ad_id),
      spendMinor: toMinor(d.spend, 'spend'),
      impressions: toInt(d.impressions, 'impressions'),
      clicks: toInt(d.clicks, 'clicks'),
      linkClicks: d.inline_link_clicks == null ? null : toInt(d.inline_link_clicks, 'inline_link_clicks'),
    };
  }

  private async pageThrough<T>(
    firstUrl: string,
    maxPages: number,
    mapRow: (d: any) => T,
  ): Promise<{ rows: T[]; truncated: boolean }> {
    let url: string | null = firstUrl;
    const rows: T[] = [];
    let pages = 0;

    while (url) {
      const res = await this.fetchImpl(url);
      if (!res.ok) throw new Error(`META insights ${res.status}`);
      const json = (await res.json()) as { data?: any[]; paging?: { next?: string } };
      for (const d of json.data ?? []) rows.push(mapRow(d));
      pages += 1;
      const next = json.paging?.next ?? null;
      if (next && pages >= maxPages) return { rows, truncated: true };
      url = next;
    }

    return { rows, truncated: false };
  }

  private async fetchAdDetails(
    input: AdInsightsFetchInput,
    adIds: string[],
  ): Promise<{ byAdId: Map<string, AdDetail>; truncated: boolean }> {
    const byAdId = new Map<string, AdDetail>();
    if (adIds.length === 0) return { byAdId, truncated: false };

    try {
      const truncated = await this.pageAds(input, EXPANDED_ADS_FIELDS, EXPANDED_ADS_LIMIT, true, byAdId);
      return { byAdId, truncated };
    } catch (err) {
      // Creative content must never fail the spend sync: retry from page 1 with the link-only
      // request, leaving creative undefined so stored content is not overwritten.
      logger.warn('Meta creative fields rejected, retrying without them', {
        status: err instanceof AdsRequestError ? err.status : undefined,
      });
      byAdId.clear();
      const truncated = await this.pageAds(input, LINK_ONLY_ADS_FIELDS, LINK_ONLY_ADS_LIMIT, false, byAdId);
      return { byAdId, truncated };
    }
  }

  private async pageAds(
    input: AdInsightsFetchInput,
    fields: string,
    limit: number,
    withCreative: boolean,
    out: Map<string, AdDetail>,
  ): Promise<boolean> {
    const q = new URLSearchParams({ fields, limit: String(limit), access_token: input.accessToken });
    let url: string | null = `${GRAPH}/${input.externalAccountId}/ads?${q.toString()}`;
    let pages = 0;

    while (url) {
      const res = await this.fetchImpl(url);
      if (!res.ok) throw new AdsRequestError(res.status);
      const json = (await res.json()) as { data?: any[]; paging?: { next?: string } };
      for (const d of json.data ?? []) {
        const creative = d.creative ?? {};
        const entry: AdDetail = { link: metaCreativeLink(creative) };
        if (withCreative) {
          entry.creative = parseMetaCreative(creative);
          entry.conversionPixelId = d.adset?.promoted_object?.pixel_id ? String(d.adset.promoted_object.pixel_id) : null;
        }
        out.set(String(d.id), entry);
      }
      pages += 1;
      const next = json.paging?.next ?? null;
      if (next && pages >= this.maxPages) return true;
      url = next;
    }

    return false;
  }
}
