import { describe, it, expect, vi } from 'vitest';

const { logger } = vi.hoisted(() => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), child: vi.fn() },
}));
vi.mock('@/lib/logger', () => ({ createLogger: () => logger }));

import { MetaInsightsAdapter } from './insights.adapter';

const INSIGHTS_PAGE = {
  data: [
    {
      ad_id: 'ad-1',
      ad_name: 'Glow Ad',
      campaign_id: 'camp-1',
      campaign_name: 'Glow Camp',
      adset_id: 'set-1',
      adset_name: 'Glow Set',
      date_start: '2026-09-11',
      spend: '12.34',
      impressions: '1000',
      clicks: '120',
      inline_link_clicks: '95',
      account_currency: 'USD',
      actions: [
        { action_type: 'purchase', value: '3' },
        { action_type: 'landing_page_view', value: '80' },
        { action_type: 'initiate_checkout', value: '9' },
        { action_type: 'offsite_conversion.fb_pixel_initiate_checkout', value: '9' },
        { action_type: 'onsite_web_initiate_checkout', value: '9' },
        { action_type: 'omni_initiated_checkout', value: '9' },
      ],
      action_values: [{ action_type: 'purchase', value: '150.50' }],
    },
  ],
  paging: {},
};

const CREATIVE_PAGE = {
  data: [
    { id: 'ad-1', creative: { object_story_spec: { link_data: { link: 'https://shop.x.com/lp-glow?utm_source=fb' } } } },
  ],
  paging: {},
};

function fetchStub(responses: unknown[]) {
  const calls: string[] = [];
  let i = 0;
  const impl = vi.fn(async (url: string) => {
    calls.push(url);
    const body = responses[Math.min(i, responses.length - 1)];
    i += 1;
    return { ok: true, status: 200, json: async () => body } as unknown as Response;
  });
  return { impl, calls };
}

describe('MetaInsightsAdapter.fetchAdInsights', () => {
  it('maps one insight row per ad per day, in minor units', async () => {
    const { impl } = fetchStub([INSIGHTS_PAGE, CREATIVE_PAGE]);
    const adapter = new MetaInsightsAdapter(impl as never);
    const { rows, truncated } = await adapter.fetchAdInsights({
      accessToken: 't',
      externalAccountId: 'act_1',
      start: '2026-09-10',
      end: '2026-09-12',
    });

    expect(truncated).toBe(false);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      externalAdId: 'ad-1',
      name: 'Glow Ad',
      campaignExternalId: 'camp-1',
      adsetExternalId: 'set-1',
      date: '2026-09-11',
      currency: 'USD',
      spendMinor: 1234,
      impressions: 1000,
      clicks: 120,
      linkClicks: 95,
      conversions: 3,
      initiateCheckout: 9,
      conversionValueMinor: 15050,
      destinationUrl: 'https://shop.x.com/lp-glow?utm_source=fb',
    });
  });

  it('reads only the deduplicated initiate_checkout action, never the sum of its platform aliases', async () => {
    const { impl } = fetchStub([INSIGHTS_PAGE, CREATIVE_PAGE]);
    const { rows } = await new MetaInsightsAdapter(impl as never).fetchAdInsights({
      accessToken: 't',
      externalAccountId: 'act_1',
      start: '2026-09-10',
      end: '2026-09-12',
    });
    // The fixture carries the same 9 checkouts under four action_type aliases.
    expect(rows[0].initiateCheckout).toBe(9);
  });

  it('reports a missing checkout-start action as null, not 0, so the UI can show it as unreported', async () => {
    const page = { data: [{ ...INSIGHTS_PAGE.data[0], actions: [{ action_type: 'purchase', value: '3' }] }], paging: {} };
    const { impl } = fetchStub([page, CREATIVE_PAGE]);
    const { rows } = await new MetaInsightsAdapter(impl as never).fetchAdInsights({
      accessToken: 't',
      externalAccountId: 'act_1',
      start: '2026-09-10',
      end: '2026-09-12',
    });
    expect(rows[0].initiateCheckout).toBeNull();
  });

  it('requests the daily breakdown, otherwise the window collapses into one aggregate row', async () => {
    const { impl, calls } = fetchStub([INSIGHTS_PAGE, CREATIVE_PAGE]);
    await new MetaInsightsAdapter(impl as never).fetchAdInsights({
      accessToken: 't',
      externalAccountId: 'act_1',
      start: '2026-09-10',
      end: '2026-09-12',
    });
    expect(calls[0]).toContain('time_increment=1');
    expect(calls[0]).toContain('level=ad');
  });

  it('leaves destinationUrl null when the creative has no link instead of dropping the row', async () => {
    const { impl } = fetchStub([INSIGHTS_PAGE, { data: [{ id: 'ad-1', creative: {} }], paging: {} }]);
    const { rows } = await new MetaInsightsAdapter(impl as never).fetchAdInsights({
      accessToken: 't',
      externalAccountId: 'act_1',
      start: '2026-09-10',
      end: '2026-09-12',
    });
    expect(rows[0].destinationUrl).toBeNull();
    expect(rows[0].spendMinor).toBe(1234);
  });

  it('refuses to guess a currency when account_currency is missing, instead of defaulting to USD', async () => {
    const noCurrency = { data: [{ ...INSIGHTS_PAGE.data[0], account_currency: undefined }], paging: {} };
    const { impl } = fetchStub([noCurrency, CREATIVE_PAGE]);
    await expect(
      new MetaInsightsAdapter(impl as never).fetchAdInsights({
        accessToken: 't',
        externalAccountId: 'act_1',
        start: '2026-09-10',
        end: '2026-09-12',
      }),
    ).rejects.toThrow(/refusing to guess/);
  });

  it('reports truncated when it stops at the page cap', async () => {
    const paged = { ...INSIGHTS_PAGE, paging: { next: 'https://graph.facebook.com/next' } };
    const { impl } = fetchStub([paged]);
    const { truncated } = await new MetaInsightsAdapter(impl as never, 2).fetchAdInsights({
      accessToken: 't',
      externalAccountId: 'act_1',
      start: '2026-09-10',
      end: '2026-09-12',
    });
    expect(truncated).toBe(true);
  });

  it('reports truncated from a capped /ads join alone, while insights pagination is not capped, and keeps spend for the ad whose link the cap dropped', async () => {
    const twoAdInsights = {
      data: [
        INSIGHTS_PAGE.data[0],
        {
          ad_id: 'ad-2',
          ad_name: 'Bloom Ad',
          campaign_id: 'camp-1',
          campaign_name: 'Glow Camp',
          adset_id: 'set-1',
          adset_name: 'Glow Set',
          date_start: '2026-09-11',
          spend: '56.78',
          impressions: '2000',
          clicks: '200',
          inline_link_clicks: '150',
          account_currency: 'USD',
          actions: [],
          action_values: [],
        },
      ],
      // No `next`: the insights loop finishes in one page regardless of maxPages.
      paging: {},
    };
    // Only ad-1's creative is on this page; ad-2's would be on a second /ads page that the
    // maxPages=1 cap below stops the adapter from ever requesting.
    const cappedAdsPage = {
      data: [{ id: 'ad-1', creative: { object_story_spec: { link_data: { link: 'https://shop.x.com/lp-glow' } } } }],
      paging: { next: 'https://graph.facebook.com/adsnext' },
    };
    const calls: string[] = [];
    const impl = vi.fn(async (url: string) => {
      calls.push(url);
      const body = url.includes('/insights') ? twoAdInsights : cappedAdsPage;
      return { ok: true, status: 200, json: async () => body } as unknown as Response;
    });

    const { rows, truncated } = await new MetaInsightsAdapter(impl as never, 1).fetchAdInsights({
      accessToken: 't',
      externalAccountId: 'act_1',
      start: '2026-09-10',
      end: '2026-09-12',
    });

    expect(truncated).toBe(true);
    const ad1 = rows.find((r) => r.externalAdId === 'ad-1');
    const ad2 = rows.find((r) => r.externalAdId === 'ad-2');
    expect(ad1?.destinationUrl).toBe('https://shop.x.com/lp-glow');
    expect(ad1?.spendMinor).toBe(1234);
    // ad-2's link never arrived (its /ads page was past the cap), but its spend must survive.
    expect(ad2?.destinationUrl).toBeNull();
    expect(ad2?.spendMinor).toBe(5678);
  });

  it('logs a warning and defaults to 0 instead of throwing when spend does not parse as a number', async () => {
    logger.warn.mockClear();
    const malformedSpend = {
      ...INSIGHTS_PAGE,
      data: [{ ...INSIGHTS_PAGE.data[0], spend: '1,234.56' }],
    };
    const { impl } = fetchStub([malformedSpend, CREATIVE_PAGE]);
    const { rows } = await new MetaInsightsAdapter(impl as never).fetchAdInsights({
      accessToken: 't',
      externalAccountId: 'act_1',
      start: '2026-09-10',
      end: '2026-09-12',
    });

    expect(rows[0].spendMinor).toBe(0);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(expect.any(String), { field: 'spend', value: '1,234.56' });
  });

  it('throws on a non-ok response so the caller records a failed sync run', async () => {
    const impl = vi.fn(async () => ({ ok: false, status: 400, json: async () => ({}) }) as unknown as Response);
    await expect(
      new MetaInsightsAdapter(impl as never).fetchAdInsights({
        accessToken: 't',
        externalAccountId: 'act_1',
        start: '2026-09-10',
        end: '2026-09-12',
      }),
    ).rejects.toThrow(/META insights 400/);
  });
});

describe('MetaInsightsAdapter /ads field selection', () => {
  // Meta rejects the whole request with "(#100) Tried accessing nonexisting field
  // (link_destination_url)" because that field does not exist on adcreative. Requesting it made
  // every account that actually HAS ads fail its entire sync, while empty accounts passed because
  // the /ads hop is skipped when there are no ad ids.
  it('never requests link_destination_url, a field adcreative does not have', async () => {
    const { impl, calls } = fetchStub([INSIGHTS_PAGE, CREATIVE_PAGE]);
    await new MetaInsightsAdapter(impl as never).fetchAdInsights({
      accessToken: 't',
      externalAccountId: 'act_1',
      start: '2026-09-10',
      end: '2026-09-12',
    });
    const adsCall = calls.find((u) => u.includes('/ads?'));
    expect(adsCall).toBeDefined();
    expect(decodeURIComponent(adsCall as string)).not.toContain('link_destination_url');
  });
});

describe('MetaInsightsAdapter creative content', () => {
  const input = { accessToken: 't', externalAccountId: 'act_1', start: '2026-09-10', end: '2026-09-12' };
  const EXPANDED_PAGE = {
    data: [
      {
        id: 'ad-1',
        creative: {
          id: 'cr-1',
          object_story_spec: { link_data: { link: 'https://shop.x.com/lp-glow' } },
          thumbnail_url: 'thumb',
          title: 'Headline',
        },
        adset: { promoted_object: { pixel_id: '360011', custom_event_type: 'PURCHASE' }, id: 's-1' },
      },
    ],
    paging: {},
  };

  function sequence(steps: Array<{ ok: boolean; status: number; body: unknown } | 'throw'>) {
    const calls: string[] = [];
    let i = 0;
    const impl = vi.fn(async (url: string) => {
      calls.push(url);
      const step = steps[Math.min(i, steps.length - 1)];
      i += 1;
      if (step === 'throw') throw new Error('network');
      return { ok: step.ok, status: step.status, json: async () => step.body } as unknown as Response;
    });
    return { impl, calls };
  }
  const ok = (body: unknown) => ({ ok: true, status: 200, body });
  const bad = (status: number) => ({ ok: false, status, body: {} });

  it('requests creative fields at 200 per page and attaches parsed content', async () => {
    const { impl, calls } = sequence([ok(INSIGHTS_PAGE), ok(EXPANDED_PAGE)]);
    const { rows } = await new MetaInsightsAdapter(impl as never).fetchAdInsights(input);
    const q = new URL(calls[1]).searchParams;
    expect(q.get('limit')).toBe('200');
    for (const f of ['thumbnail_url', 'asset_feed_spec', 'title', 'body']) expect(q.get('fields')).toContain(f);
    expect(q.get('fields')).toContain('creative.thumbnail_width(320).thumbnail_height(320){');
    expect(q.get('thumbnail_width')).toBeNull();
    expect(rows[0].creative?.creativeExternalId).toBe('cr-1');
    expect(rows[0].creative?.headline).toBe('Headline');
    expect(q.get('fields')).toContain('adset{promoted_object}');
    expect(rows[0].conversionPixelId).toBe('360011');
    expect(rows[0].destinationUrl).toBe('https://shop.x.com/lp-glow');
  });

  it('retries from page 1 with the link-only request when the expanded one fails, leaving creative undefined', async () => {
    const { impl, calls } = sequence([ok(INSIGHTS_PAGE), bad(400), ok(CREATIVE_PAGE)]);
    const { rows } = await new MetaInsightsAdapter(impl as never).fetchAdInsights(input);
    const q = new URL(calls[2]).searchParams;
    expect(q.get('limit')).toBe('500');
    expect(q.get('fields')).toBe('id,creative{object_story_spec,effective_object_story_id}');
    expect(rows[0].creative).toBeUndefined();
    expect(rows[0].conversionPixelId).toBeUndefined();
    expect(rows[0].destinationUrl).toBe('https://shop.x.com/lp-glow?utm_source=fb');
    expect(logger.warn).toHaveBeenCalledWith('Meta creative fields rejected, retrying without them', { status: 400 });
  });

  it('falls back on a network error of the expanded request too', async () => {
    const { impl } = sequence([ok(INSIGHTS_PAGE), 'throw', ok(CREATIVE_PAGE)]);
    const { rows } = await new MetaInsightsAdapter(impl as never).fetchAdInsights(input);
    expect(rows[0].creative).toBeUndefined();
    expect(rows[0].destinationUrl).not.toBeNull();
  });

  it('throws when the fallback request also fails', async () => {
    const { impl } = sequence([ok(INSIGHTS_PAGE), bad(400), bad(500)]);
    await expect(new MetaInsightsAdapter(impl as never).fetchAdInsights(input)).rejects.toThrow(/META ads 500/);
  });
});

describe('MetaInsightsAdapter.fetchAccountTimezone', () => {
  it('reads timezone_name off the ad account', async () => {
    const impl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ timezone_name: 'America/Los_Angeles' }),
    }) as unknown as Response);
    const tz = await new MetaInsightsAdapter(impl as never).fetchAccountTimezone({
      accessToken: 't',
      externalAccountId: 'act_1',
    });
    expect(tz).toBe('America/Los_Angeles');
  });
});

describe('MetaInsightsAdapter breakdown fetches', () => {
  const input = { accessToken: 't', externalAccountId: 'act_1', start: '2026-09-10', end: '2026-09-12' };
  const base = {
    ad_id: 'ad-1',
    date_start: '2026-09-11',
    spend: '1.50',
    impressions: '100',
    clicks: '10',
    inline_link_clicks: '7',
    account_currency: 'USD',
  };

  it('fetchHourlyInsights requests the advertiser-timezone hourly breakdown and parses the hour', async () => {
    const page = { data: [{ ...base, hourly_stats_aggregated_by_advertiser_time_zone: '05:00:00 - 05:59:59' }], paging: {} };
    const { impl, calls } = fetchStub([page]);
    const { rows, truncated } = await new MetaInsightsAdapter(impl as never).fetchHourlyInsights(input);
    const q = new URL(calls[0]).searchParams;
    expect(q.get('level')).toBe('ad');
    expect(q.get('time_increment')).toBe('1');
    expect(q.get('breakdowns')).toBe('hourly_stats_aggregated_by_advertiser_time_zone');
    expect(q.get('fields')).toBe('ad_id,spend,impressions,clicks,inline_link_clicks,account_currency');
    expect(truncated).toBe(false);
    expect(rows).toEqual([
      { externalAdId: 'ad-1', date: '2026-09-11', hour: 5, currency: 'USD', spendMinor: 150, impressions: 100, clicks: 10, linkClicks: 7 },
    ]);
  });

  it('fetchHourlyInsights sets truncated at the 40 page cap', async () => {
    const page = {
      data: [{ ...base, hourly_stats_aggregated_by_advertiser_time_zone: '00:00:00 - 00:59:59' }],
      paging: { next: 'https://graph.facebook.com/next' },
    };
    const { impl } = fetchStub([page]);
    const { truncated } = await new MetaInsightsAdapter(impl as never).fetchHourlyInsights(input);
    expect(truncated).toBe(true);
    expect(impl).toHaveBeenCalledTimes(40);
  });

  it('fetchCountryInsights upper-cases countries and maps unknown to ZZ', async () => {
    const page = { data: [{ ...base, country: 'us' }, { ...base, country: 'unknown' }], paging: {} };
    const { impl, calls } = fetchStub([page]);
    const { rows } = await new MetaInsightsAdapter(impl as never).fetchCountryInsights(input);
    expect(new URL(calls[0]).searchParams.get('breakdowns')).toBe('country');
    expect(rows.map((r) => r.country)).toEqual(['US', 'ZZ']);
  });
});
