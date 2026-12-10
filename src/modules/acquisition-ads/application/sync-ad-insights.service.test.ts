import { describe, it, expect, vi } from 'vitest';
import { SyncAdInsightsService, ACTIVE_SYNC_WINDOW_DAYS, SYNC_WINDOW_DAYS, ACCOUNT_CONCURRENCY, BREAKDOWN_SYNC_MAX_DAYS, BREAKDOWN_CHUNK_DAYS } from './sync-ad-insights.service';
import type { SyncableConnection } from './sync-ad-insights.service';
import { localDayStartUtc, localHourToUtc } from '../domain/local-time';

function insightRow(over: Partial<Record<string, unknown>> = {}) {
  return {
    externalAdId: 'ad-1',
    name: 'Ad',
    status: 'ACTIVE',
    campaignExternalId: null,
    campaignName: null,
    adsetExternalId: null,
    adsetName: null,
    destinationUrl: 'https://any.example/lp-glow',
    date: '2026-09-11',
    currency: 'USD',
    spendMinor: 1000,
    impressions: 10,
    clicks: 5,
    linkClicks: 4,
    conversions: 1,
    conversionValueMinor: 5000,
    ...over,
  };
}

function deps(over: Partial<any> = {}) {
  const creativeRepo = {
    // Params typed here (rather than left inferred) so mock.calls[0] is a 3-tuple below,
    // matching the real AdCreativeRepositoryPort#upsertMany signature.
    upsertMany: vi.fn(async (_connectionId: string, _platform: string, _rows: unknown[]) => new Map([['ad-1', 'creative-1']])),
    listByConnection: vi.fn(async () => []),
    findById: vi.fn(async () => null),
    setManualFunnel: vi.fn(async () => {}),
    setAutoFunnel: vi.fn(async (_creativeId: string, _funnelId: string) => {}),
  };
  const metricRepo = { upsertMany: vi.fn(async (rows: unknown[]) => rows.length) };
  const syncRunRepo = { start: vi.fn(async () => 'run-1'), finish: vi.fn(async () => {}) };
  const insights = {
    platform: 'META',
    fetchAdInsights: vi.fn(async () => ({ rows: [insightRow()], truncated: false })),
    fetchAccountTimezone: vi.fn(async () => 'America/Los_Angeles'),
  };
  return {
    creativeRepo,
    metricRepo,
    syncRunRepo,
    // Widened to `typeof insights | null` / SyncableConnection[] so a test can reassign these
    // mocks with a different literal (e.g. reportingTimezone: null, or a null insights port)
    // without a structural type mismatch against this default.
    insightsFor: vi.fn((_platform: string): typeof insights | null => insights),
    insights,
    listConnections: vi.fn(async (): Promise<SyncableConnection[]> => [
      { id: 'conn-1', platform: 'META', externalAccountId: 'act_1', reportingTimezone: 'America/Los_Angeles' },
    ]),
    listSpendingConnectionIds: vi.fn(async (_since: string): Promise<string[]> => ['conn-1']),
    accessTokenFor: vi.fn(async () => ({ accessToken: 'tok' })),
    loadPages: vi.fn(async () => [{ id: 'page-lp', slug: 'lp-glow' }]),
    loadFunnels: vi.fn(async () => [{ id: 'funnel-a', steps: [{ pageId: 'page-lp' }] }]),
    saveAccountTimezone: vi.fn(async () => {}),
    markSynced: vi.fn(async () => {}),
    today: () => '2026-09-12',
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    ...over,
  };
}

describe('SyncAdInsightsService.syncConnection', () => {
  it('requests the account-local window of today plus the two previous days', async () => {
    const d = deps();
    await new SyncAdInsightsService(d as never).syncConnection({ connectionId: 'conn-1', windowDays: SYNC_WINDOW_DAYS });
    expect(d.insights.fetchAdInsights).toHaveBeenCalledWith(
      expect.objectContaining({ start: '2026-09-10', end: '2026-09-12' }),
    );
  });

  it('attributes the creative to the funnel owning the matched path', async () => {
    const d = deps();
    await new SyncAdInsightsService(d as never).syncConnection({ connectionId: 'conn-1', windowDays: SYNC_WINDOW_DAYS });
    const [, , rows] = d.creativeRepo.upsertMany.mock.calls[0];
    expect(rows[0]).toMatchObject({ normalizedPath: '/lp-glow', autoFunnelId: 'funnel-a', matchState: 'MATCHED' });
  });

  it('prefers the funnel the ad_id actually landed on over the destination url', async () => {
    const d = deps({ loadLandingFunnels: vi.fn(async () => new Map([['ad-1', 'funnel-landed']])) });
    await new SyncAdInsightsService(d as never).syncConnection({ connectionId: 'conn-1', windowDays: SYNC_WINDOW_DAYS });
    const [, , rows] = d.creativeRepo.upsertMany.mock.calls[0];
    expect(rows[0]).toMatchObject({ autoFunnelId: 'funnel-landed', matchState: 'MATCHED' });
  });

  it('falls back to the destination url when the ad_id never landed', async () => {
    const d = deps({ loadLandingFunnels: vi.fn(async () => new Map([['ad-other', 'funnel-landed']])) });
    d.insights.fetchAdInsights = vi.fn(async () => ({ rows: [insightRow({ destinationUrl: '' })], truncated: false }));
    await new SyncAdInsightsService(d as never).syncConnection({ connectionId: 'conn-1', windowDays: SYNC_WINDOW_DAYS });
    const [, , rows] = d.creativeRepo.upsertMany.mock.calls[0];
    expect(rows[0]).toMatchObject({ autoFunnelId: null, matchState: 'UNMATCHED' });
  });

  it('re-points creatives outside the sync window to their landing funnel', async () => {
    const d = deps({ loadLandingFunnels: vi.fn(async () => new Map([['ad-old', 'funnel-landed'], ['ad-same', 'funnel-a']])) });
    d.creativeRepo.listByConnection = vi.fn(async () => [
      { id: 'creative-1', externalAdId: 'ad-1', autoFunnelId: 'funnel-a' },
      { id: 'creative-old', externalAdId: 'ad-old', autoFunnelId: 'funnel-a' },
      { id: 'creative-same', externalAdId: 'ad-same', autoFunnelId: 'funnel-a' },
      { id: 'creative-none', externalAdId: 'ad-none', autoFunnelId: null },
    ] as never);
    await new SyncAdInsightsService(d as never).syncConnection({ connectionId: 'conn-1', windowDays: SYNC_WINDOW_DAYS });
    expect(d.creativeRepo.setAutoFunnel.mock.calls).toEqual([['creative-old', 'funnel-landed']]);
  });

  it('writes one metric row per ad per day using the creative id returned by the upsert', async () => {
    const d = deps();
    await new SyncAdInsightsService(d as never).syncConnection({ connectionId: 'conn-1', windowDays: SYNC_WINDOW_DAYS });
    expect(d.metricRepo.upsertMany).toHaveBeenCalledWith([
      expect.objectContaining({ creativeId: 'creative-1', date: '2026-09-11', spendMinor: 1000, linkClicks: 4 }),
    ]);
  });

  it('collapses duplicate ad rows across days into one creative upsert', async () => {
    const d = deps();
    d.insights.fetchAdInsights = vi.fn(async () => ({
      rows: [insightRow({ date: '2026-09-10' }), insightRow({ date: '2026-09-11' })],
      truncated: false,
    }));
    await new SyncAdInsightsService(d as never).syncConnection({ connectionId: 'conn-1', windowDays: SYNC_WINDOW_DAYS });
    const [, , rows] = d.creativeRepo.upsertMany.mock.calls[0];
    expect(rows).toHaveLength(1);
    expect(d.metricRepo.upsertMany.mock.calls[0][0]).toHaveLength(2);
  });

  it('stamps lastInsightsSyncAt so the page can show data freshness', async () => {
    const d = deps();
    await new SyncAdInsightsService(d as never).syncConnection({ connectionId: 'conn-1', windowDays: SYNC_WINDOW_DAYS });
    expect(d.markSynced).toHaveBeenCalledWith('conn-1', expect.any(Date));
  });

  it('records the run as OK with the counts', async () => {
    const d = deps();
    await new SyncAdInsightsService(d as never).syncConnection({ connectionId: 'conn-1', windowDays: SYNC_WINDOW_DAYS });
    expect(d.syncRunRepo.finish).toHaveBeenCalledWith(
      expect.objectContaining({ runId: 'run-1', status: 'OK', adsFetched: 1, daysUpserted: 1, truncated: false }),
    );
  });

  it('records truncation and warns instead of swallowing it', async () => {
    const d = deps();
    d.insights.fetchAdInsights = vi.fn(async () => ({ rows: [insightRow()], truncated: true }));
    await new SyncAdInsightsService(d as never).syncConnection({ connectionId: 'conn-1', windowDays: SYNC_WINDOW_DAYS });
    expect(d.syncRunRepo.finish).toHaveBeenCalledWith(expect.objectContaining({ truncated: true }));
    expect(d.logger.warn).toHaveBeenCalled();
  });

  it('marks the run truncated and warns when a fetched row has no matching persisted creative', async () => {
    const d = deps();
    // The insights fetch returns two ads, but the creative-repo mock (unlike the real repo) only
    // ever returns an id for 'ad-1' -- 'ad-2' is the row this guard must catch, since silently
    // continuing past it drops that ad's metrics with nothing recorded anywhere.
    d.insights.fetchAdInsights = vi.fn(async () => ({
      rows: [insightRow(), insightRow({ externalAdId: 'ad-2' })],
      truncated: false,
    }));
    await new SyncAdInsightsService(d as never).syncConnection({ connectionId: 'conn-1', windowDays: SYNC_WINDOW_DAYS });
    expect(d.metricRepo.upsertMany).toHaveBeenCalledWith([expect.objectContaining({ creativeId: 'creative-1' })]);
    expect(d.syncRunRepo.finish).toHaveBeenCalledWith(expect.objectContaining({ status: 'OK', truncated: true }));
    expect(d.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('dropped metric rows'),
      expect.objectContaining({ droppedMetrics: 1 }),
    );
  });

  it('stores the reporting timezone when the connection has none yet', async () => {
    const d = deps();
    d.listConnections = vi.fn(async () => [
      { id: 'conn-1', platform: 'META', externalAccountId: 'act_1', reportingTimezone: null },
    ]);
    await new SyncAdInsightsService(d as never).syncConnection({ connectionId: 'conn-1', windowDays: SYNC_WINDOW_DAYS });
    expect(d.saveAccountTimezone).toHaveBeenCalledWith('conn-1', 'America/Los_Angeles');
  });
});

describe('SyncAdInsightsService.syncAll', () => {
  it('isolates a failing account so the others still sync', async () => {
    const d = deps();
    d.listConnections = vi.fn(async () => [
      { id: 'bad', platform: 'META', externalAccountId: 'a', reportingTimezone: 'UTC' },
      { id: 'good', platform: 'META', externalAccountId: 'b', reportingTimezone: 'UTC' },
    ]);
    d.insights.fetchAdInsights = vi.fn(async (input: any) =>
      input.externalAccountId === 'a' ? Promise.reject(new Error('boom')) : { rows: [insightRow()], truncated: false },
    );

    const summary = await new SyncAdInsightsService(d as never).syncAll();

    expect(summary).toMatchObject({ connections: 2, ok: 1, failed: 1 });
    expect(d.syncRunRepo.finish).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'FAILED', error: expect.stringContaining('boom') }),
    );
  });

  it('skips platforms with no insights adapter rather than throwing', async () => {
    const d = deps();
    d.listConnections = vi.fn(async () => [
      { id: 'bing', platform: 'BING_ADS', externalAccountId: 'b', reportingTimezone: 'UTC' },
    ]);
    d.insightsFor = vi.fn(() => null);
    const summary = await new SyncAdInsightsService(d as never).syncAll();
    expect(summary).toMatchObject({ connections: 1, ok: 0, failed: 0, skipped: 1 });
  });

  it('lets other accounts in the same batch sync when syncRunRepo.start rejects for one', async () => {
    const d = deps();
    d.listConnections = vi.fn(async (): Promise<SyncableConnection[]> => [
      { id: 'bad', platform: 'META', externalAccountId: 'a', reportingTimezone: 'UTC' },
      { id: 'good', platform: 'META', externalAccountId: 'b', reportingTimezone: 'UTC' },
    ]);
    d.syncRunRepo.start = vi.fn(async (input: { connectionId: string }) =>
      input.connectionId === 'bad' ? Promise.reject(new Error('db unavailable')) : 'run-good',
    );

    const summary = await new SyncAdInsightsService(d as never).syncAll();

    expect(summary).toMatchObject({ connections: 2, ok: 1, failed: 1 });
    expect(d.syncRunRepo.finish).toHaveBeenCalledWith(expect.objectContaining({ runId: 'run-good', status: 'OK' }));
    // No run row exists for 'bad' since start() itself is what rejected, so finish() is called
    // exactly once, for 'good' only.
    expect(d.syncRunRepo.finish).toHaveBeenCalledTimes(1);
  });

  it('does not throw when listConnections rejects; reports an empty sweep and logs the error', async () => {
    const d = deps();
    d.listConnections = vi.fn(async () => {
      throw new Error('network down');
    });

    const summary = await new SyncAdInsightsService(d as never).syncAll();

    expect(summary).toEqual({ connections: 0, ok: 0, failed: 0, skipped: 0 });
    expect(d.logger.error).toHaveBeenCalled();
  });

  it('keeps later batches running after an earlier batch has a rejection', async () => {
    const d = deps();
    const connections: SyncableConnection[] = Array.from({ length: ACCOUNT_CONCURRENCY + 1 }, (_, i) => ({
      id: `c${i + 1}`,
      platform: 'META',
      externalAccountId: `a${i + 1}`,
      reportingTimezone: 'UTC',
    }));
    d.listConnections = vi.fn(async (): Promise<SyncableConnection[]> => connections);
    // c1 is in the first batch (indexes 0..ACCOUNT_CONCURRENCY-1) and fails; c(ACCOUNT_CONCURRENCY+1)
    // only runs in the second batch, so it proves the sweep did not stop after the first rejection.
    d.insights.fetchAdInsights = vi.fn(async (input: { externalAccountId: string }) =>
      input.externalAccountId === 'a1'
        ? Promise.reject(new Error('boom'))
        : { rows: [insightRow()], truncated: false },
    );

    const summary = await new SyncAdInsightsService(d as never).syncAll();

    expect(summary).toMatchObject({ connections: ACCOUNT_CONCURRENCY + 1, ok: ACCOUNT_CONCURRENCY, failed: 1 });
    const lastConnectionId = `c${ACCOUNT_CONCURRENCY + 1}`;
    expect(d.markSynced.mock.calls.map((c: unknown[]) => c[0])).toContain(lastConnectionId);
  });
});

function hourlyRow(over: Partial<Record<string, unknown>> = {}) {
  return {
    externalAdId: 'ad-1',
    date: '2026-09-11',
    hour: 13,
    currency: 'USD',
    spendMinor: 100,
    impressions: 10,
    clicks: 2,
    linkClicks: 1,
    ...over,
  };
}

function countryRow(over: Partial<Record<string, unknown>> = {}) {
  return {
    externalAdId: 'ad-1',
    date: '2026-09-11',
    country: 'US',
    currency: 'USD',
    spendMinor: 300,
    impressions: 30,
    clicks: 3,
    linkClicks: 2,
    ...over,
  };
}

function breakdownDeps(over: Partial<any> = {}) {
  const d = deps(over);
  const insights = d.insights as any;
  insights.fetchHourlyInsights = vi.fn(async () => ({ rows: [hourlyRow()], truncated: false }));
  insights.fetchCountryInsights = vi.fn(async () => ({ rows: [countryRow()], truncated: false }));
  const hourlyRepo = { replaceWindow: vi.fn(async (input: { rows: unknown[] }) => input.rows.length) };
  const countryRepo = { replaceWindow: vi.fn(async (input: { rows: unknown[] }) => input.rows.length) };
  return Object.assign(d, { hourlyRepo, countryRepo, insights: insights as typeof d.insights & Record<string, any> });
}

async function runSync(d: ReturnType<typeof breakdownDeps>) {
  return new SyncAdInsightsService(d as never).syncConnection({ connectionId: 'conn-1', windowDays: SYNC_WINDOW_DAYS });
}

describe('SyncAdInsightsService breakdowns', () => {
  const tz = 'America/Los_Angeles';

  it('writes hourly rows over the account-local window in UTC and country rows over the account days', async () => {
    const d = breakdownDeps();
    const result = await runSync(d);

    expect(result.status).toBe('OK');
    expect(d.insights.fetchHourlyInsights).toHaveBeenCalledWith(
      expect.objectContaining({ start: '2026-09-10', end: '2026-09-12', accessToken: 'tok' }),
    );
    expect(d.hourlyRepo.replaceWindow).toHaveBeenCalledWith({
      connectionId: 'conn-1',
      from: localDayStartUtc('2026-09-10', tz),
      to: localDayStartUtc('2026-09-13', tz),
      rows: [
        {
          creativeId: 'creative-1',
          hourStart: localHourToUtc('2026-09-11', 13, tz),
          currency: 'USD',
          spendMinor: 100,
          impressions: 10,
          clicks: 2,
          linkClicks: 1,
        },
      ],
    });
    expect(d.countryRepo.replaceWindow).toHaveBeenCalledWith({
      connectionId: 'conn-1',
      start: '2026-09-10',
      end: '2026-09-12',
      rows: [
        {
          creativeId: 'creative-1',
          date: '2026-09-11',
          country: 'US',
          currency: 'USD',
          spendMinor: 300,
          impressions: 30,
          clicks: 3,
          linkClicks: 2,
        },
      ],
    });
    const finish = (d.syncRunRepo.finish.mock.calls as unknown as Array<[Record<string, unknown>]>)[0][0];
    expect(finish.status).toBe('OK');
    expect(finish.breakdownError).toBeUndefined();
  });

  it('runs the breakdowns before the run is finished', async () => {
    const d = breakdownDeps();
    await runSync(d);
    const countryOrder = d.countryRepo.replaceWindow.mock.invocationCallOrder[0];
    const finishOrder = d.syncRunRepo.finish.mock.invocationCallOrder[0];
    expect(countryOrder).toBeLessThan(finishOrder);
  });

  it('clears the hourly window and records breakdownError when the hourly fetch throws, keeping the run OK', async () => {
    const d = breakdownDeps();
    d.insights.fetchHourlyInsights = vi.fn(async () => {
      throw new Error('hourly boom');
    });
    const result = await runSync(d);

    expect(result.status).toBe('OK');
    expect(d.metricRepo.upsertMany).toHaveBeenCalled();
    expect(d.hourlyRepo.replaceWindow).toHaveBeenCalledWith(expect.objectContaining({ connectionId: 'conn-1', rows: [] }));
    expect(d.countryRepo.replaceWindow).toHaveBeenCalledWith(
      expect.objectContaining({ rows: [expect.objectContaining({ country: 'US' })] }),
    );
    expect(d.syncRunRepo.finish).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'OK', breakdownError: expect.stringContaining('hourly boom') }),
    );
    expect(d.logger.warn).toHaveBeenCalled();
  });

  it('treats a truncated hourly fetch as a failure and writes no partial set', async () => {
    const d = breakdownDeps();
    d.insights.fetchHourlyInsights = vi.fn(async () => ({ rows: [hourlyRow()], truncated: true }));
    await runSync(d);

    expect(d.hourlyRepo.replaceWindow).toHaveBeenCalledWith(expect.objectContaining({ rows: [] }));
    expect(d.syncRunRepo.finish).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'OK', breakdownError: expect.stringMatching(/hourly.*page cap/i) }),
    );
  });

  it('treats an hourly row whose ad has no persisted creative as a failure', async () => {
    const d = breakdownDeps();
    d.insights.fetchHourlyInsights = vi.fn(async () => ({
      rows: [hourlyRow(), hourlyRow({ externalAdId: 'ad-missing' })],
      truncated: false,
    }));
    await runSync(d);

    expect(d.hourlyRepo.replaceWindow).toHaveBeenCalledWith(expect.objectContaining({ rows: [] }));
    expect(d.syncRunRepo.finish).toHaveBeenCalledWith(
      expect.objectContaining({ breakdownError: expect.stringMatching(/hourly.*creative/i) }),
    );
  });

  it('uses a creative persisted earlier when the ad is missing from this run\'s daily rows', async () => {
    const d = breakdownDeps();
    d.creativeRepo.listByConnection = vi.fn(async () => [{ id: 'creative-old', externalAdId: 'ad-old' }] as never);
    d.insights.fetchHourlyInsights = vi.fn(async () => ({ rows: [hourlyRow({ externalAdId: 'ad-old' })], truncated: false }));
    await runSync(d);

    expect(d.hourlyRepo.replaceWindow).toHaveBeenCalledWith(
      expect.objectContaining({ rows: [expect.objectContaining({ creativeId: 'creative-old' })] }),
    );
  });

  it('skips hourly without writing when the timezone is still unknown after the fetch attempt', async () => {
    const d = breakdownDeps();
    d.listConnections = vi.fn(async () => [
      { id: 'conn-1', platform: 'META', externalAccountId: 'act_1', reportingTimezone: null },
    ]);
    d.insights.fetchAccountTimezone = vi.fn(async () => null) as never;
    const result = await runSync(d);

    expect(result.status).toBe('OK');
    expect(d.insights.fetchHourlyInsights).not.toHaveBeenCalled();
    expect(d.hourlyRepo.replaceWindow).not.toHaveBeenCalled();
    expect(d.countryRepo.replaceWindow).toHaveBeenCalledWith(
      expect.objectContaining({ rows: [expect.objectContaining({ country: 'US' })] }),
    );
    expect(d.logger.warn).toHaveBeenCalled();
  });

  it('uses the timezone fetched in this run when the connection had none', async () => {
    const d = breakdownDeps();
    d.listConnections = vi.fn(async () => [
      { id: 'conn-1', platform: 'META', externalAccountId: 'act_1', reportingTimezone: null },
    ]);
    await runSync(d);
    expect(d.hourlyRepo.replaceWindow).toHaveBeenCalledWith(
      expect.objectContaining({ rows: [expect.objectContaining({ hourStart: localHourToUtc('2026-09-11', 13, tz) })] }),
    );
  });

  it('makes no breakdown calls for a port without the optional methods', async () => {
    const d = breakdownDeps();
    delete d.insights.fetchHourlyInsights;
    delete d.insights.fetchCountryInsights;
    await runSync(d);

    expect(d.hourlyRepo.replaceWindow).not.toHaveBeenCalled();
    expect(d.countryRepo.replaceWindow).not.toHaveBeenCalled();
    const finish = (d.syncRunRepo.finish.mock.calls as unknown as Array<[Record<string, unknown>]>)[0][0];
    expect(finish.breakdownError).toBeUndefined();
  });

  it('sums rows that share a unique key, such as several unknown countries normalized to ZZ', async () => {
    const d = breakdownDeps();
    d.insights.fetchCountryInsights = vi.fn(async () => ({
      rows: [
        countryRow({ country: 'ZZ', spendMinor: 10, impressions: 1, clicks: 1, linkClicks: null }),
        countryRow({ country: 'ZZ', spendMinor: 20, impressions: 2, clicks: 0, linkClicks: 3 }),
        countryRow({ country: 'US' }),
      ],
      truncated: false,
    }));
    d.insights.fetchHourlyInsights = vi.fn(async () => ({
      rows: [hourlyRow({ linkClicks: null }), hourlyRow({ spendMinor: 5, linkClicks: null })],
      truncated: false,
    }));
    await runSync(d);

    const countryRows = d.countryRepo.replaceWindow.mock.calls[0][0].rows as any[];
    expect(countryRows).toHaveLength(2);
    expect(countryRows.find((r) => r.country === 'ZZ')).toMatchObject({
      spendMinor: 30,
      impressions: 3,
      clicks: 1,
      linkClicks: 3,
    });
    const hourlyRows = d.hourlyRepo.replaceWindow.mock.calls[0][0].rows as any[];
    expect(hourlyRows).toEqual([expect.objectContaining({ spendMinor: 105, impressions: 20, clicks: 4, linkClicks: null })]);
  });

  it('fails the breakdown instead of summing rows of the same key in different currencies', async () => {
    const d = breakdownDeps();
    d.insights.fetchCountryInsights = vi.fn(async () => ({
      rows: [countryRow({ country: 'ZZ' }), countryRow({ country: 'ZZ', currency: 'EUR' })],
      truncated: false,
    }));
    await runSync(d);

    expect(d.countryRepo.replaceWindow).toHaveBeenCalledWith(expect.objectContaining({ rows: [] }));
    expect(d.syncRunRepo.finish).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'OK', breakdownError: expect.stringMatching(/country.*currenc/i) }),
    );
  });

  it('keeps the run OK when clearing a failed breakdown also fails', async () => {
    const d = breakdownDeps();
    d.insights.fetchCountryInsights = vi.fn(async () => {
      throw new Error('country boom');
    });
    d.countryRepo.replaceWindow = vi.fn(async () => {
      throw new Error('db down');
    });
    const result = await runSync(d);
    expect(result.status).toBe('OK');
    expect(d.syncRunRepo.finish).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'OK', breakdownError: expect.stringContaining('country boom') }),
    );
  });
});

describe('SyncAdInsightsService breakdowns, fix round 1', () => {
  const tz = 'America/Los_Angeles';

  it('caps the breakdown window at the last BREAKDOWN_SYNC_MAX_DAYS days while the daily sync keeps windowDays', async () => {
    const d = breakdownDeps();
    await new SyncAdInsightsService(d as never).syncConnection({ connectionId: 'conn-1', windowDays: 30 });

    expect(BREAKDOWN_SYNC_MAX_DAYS).toBe(7);
    expect(d.insights.fetchAdInsights).toHaveBeenCalledWith(expect.objectContaining({ start: '2026-08-14', end: '2026-09-12' }));
    expect(d.insights.fetchHourlyInsights).toHaveBeenCalledWith(expect.objectContaining({ start: '2026-09-06', end: '2026-09-12' }));
    expect(d.insights.fetchCountryInsights).toHaveBeenCalledWith(expect.objectContaining({ start: '2026-09-06', end: '2026-09-12' }));
    expect(d.hourlyRepo.replaceWindow).toHaveBeenCalledWith(
      expect.objectContaining({ from: localDayStartUtc('2026-09-06', tz), to: localDayStartUtc('2026-09-13', tz) }),
    );
    expect(d.countryRepo.replaceWindow).toHaveBeenCalledWith(expect.objectContaining({ start: '2026-09-06', end: '2026-09-12' }));
  });

  it('does not cap the window of syncBreakdowns', async () => {
    const d = breakdownDeps();
    d.creativeRepo.listByConnection = vi.fn(async () => [{ id: 'creative-9', externalAdId: 'ad-1' }] as never);
    await new SyncAdInsightsService(d as never).syncBreakdowns({ connectionId: 'conn-1', windowDays: 30 });
    expect(d.insights.fetchHourlyInsights).toHaveBeenCalledWith(expect.objectContaining({ start: '2026-08-14' }));
    expect(d.insights.fetchHourlyInsights).toHaveBeenCalledWith(expect.objectContaining({ end: '2026-09-12' }));
  });

  it('turns an invalid account timezone into an hourly failure, keeping the run OK', async () => {
    const d = breakdownDeps();
    d.listConnections = vi.fn(async () => [
      { id: 'conn-1', platform: 'META', externalAccountId: 'act_1', reportingTimezone: 'Not/AZone' },
    ]);
    d.today = () => '2026-09-12';
    const result = await runSync(d);

    expect(result.status).toBe('OK');
    expect(d.hourlyRepo.replaceWindow).not.toHaveBeenCalled();
    expect(d.countryRepo.replaceWindow).toHaveBeenCalledWith(
      expect.objectContaining({ rows: [expect.objectContaining({ country: 'US' })] }),
    );
    expect(d.syncRunRepo.finish).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'OK', breakdownError: expect.stringMatching(/^hourly: /) }),
    );
  });

  it('drops platform rows outside the window without failing the breakdown', async () => {
    const d = breakdownDeps();
    d.insights.fetchHourlyInsights = vi.fn(async () => ({
      rows: [hourlyRow(), hourlyRow({ date: '2026-09-09', hour: 23, externalAdId: 'ad-unknown' }), hourlyRow({ date: '2026-09-13', hour: 0 })],
      truncated: false,
    }));
    d.insights.fetchCountryInsights = vi.fn(async () => ({
      rows: [countryRow(), countryRow({ date: '2026-09-09' }), countryRow({ date: '2026-09-13', externalAdId: 'ad-unknown' })],
      truncated: false,
    }));
    const result = await runSync(d);

    expect(result.status).toBe('OK');
    expect(d.hourlyRepo.replaceWindow).toHaveBeenCalledWith(
      expect.objectContaining({ rows: [expect.objectContaining({ hourStart: localHourToUtc('2026-09-11', 13, tz) })] }),
    );
    expect(d.countryRepo.replaceWindow).toHaveBeenCalledWith(
      expect.objectContaining({ rows: [expect.objectContaining({ date: '2026-09-11' })] }),
    );
    const finish = (d.syncRunRepo.finish.mock.calls as unknown as Array<[Record<string, unknown>]>)[0][0];
    expect(finish.breakdownError).toBeUndefined();
    expect(d.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('outside the window'),
      expect.objectContaining({ breakdown: 'hourly', dropped: 2 }),
    );
    expect(d.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('outside the window'),
      expect.objectContaining({ breakdown: 'country', dropped: 2 }),
    );
  });
});

describe('SyncAdInsightsService.syncBreakdowns', () => {
  it('maps creatives from the connection and runs only the breakdowns', async () => {
    const d = breakdownDeps();
    d.creativeRepo.listByConnection = vi.fn(async () => [{ id: 'creative-9', externalAdId: 'ad-1' }] as never);
    const result = await new SyncAdInsightsService(d as never).syncBreakdowns({ connectionId: 'conn-1', windowDays: 90 });

    expect(result).toEqual({ connectionId: 'conn-1', hourly: 'OK', country: 'OK' });
    expect(d.insights.fetchAdInsights).not.toHaveBeenCalled();
    expect(d.metricRepo.upsertMany).not.toHaveBeenCalled();
    expect(d.syncRunRepo.start).not.toHaveBeenCalled();
    expect(d.insights.fetchHourlyInsights).toHaveBeenCalledWith(expect.objectContaining({ start: '2026-09-06', end: '2026-09-12' }));
    expect(d.insights.fetchHourlyInsights).toHaveBeenLastCalledWith(expect.objectContaining({ start: '2026-06-15', end: '2026-06-20' }));
    expect(d.hourlyRepo.replaceWindow).toHaveBeenCalledWith(
      expect.objectContaining({ rows: [expect.objectContaining({ creativeId: 'creative-9' })] }),
    );
  });

  it('drops rows for ads with no persisted creative, logs the count and still writes the chunk', async () => {
    const d = breakdownDeps();
    d.creativeRepo.listByConnection = vi.fn(async () => [{ id: 'creative-9', externalAdId: 'ad-1' }] as never);
    d.insights.fetchHourlyInsights = vi.fn(async () => ({
      rows: [hourlyRow(), hourlyRow({ externalAdId: 'ad-unknown' }), hourlyRow({ externalAdId: 'ad-unknown', hour: 14 })],
      truncated: false,
    }));
    const result = await new SyncAdInsightsService(d as never).syncBreakdowns({ connectionId: 'conn-1', windowDays: 3 });

    expect(result).toEqual({ connectionId: 'conn-1', hourly: 'OK', country: 'OK' });
    expect(d.hourlyRepo.replaceWindow).toHaveBeenCalledWith(
      expect.objectContaining({ rows: [expect.objectContaining({ creativeId: 'creative-9' })] }),
    );
    expect(d.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('no persisted creative'),
      expect.objectContaining({ breakdown: 'hourly', dropped: 2 }),
    );
  });

  it('reports both OK with zero rows for a connection with no creatives', async () => {
    const d = breakdownDeps();
    d.insights.fetchHourlyInsights = vi.fn(async () => ({ rows: [], truncated: false }));
    d.insights.fetchCountryInsights = vi.fn(async () => ({ rows: [], truncated: false }));
    const result = await new SyncAdInsightsService(d as never).syncBreakdowns({ connectionId: 'conn-1', windowDays: 3 });

    expect(result).toEqual({ connectionId: 'conn-1', hourly: 'OK', country: 'OK' });
    expect(d.hourlyRepo.replaceWindow).toHaveBeenCalledWith(expect.objectContaining({ rows: [] }));
    expect(d.countryRepo.replaceWindow).toHaveBeenCalledWith(expect.objectContaining({ rows: [] }));
  });

  it('reports a failed breakdown with its error', async () => {
    const d = breakdownDeps();
    d.insights.fetchCountryInsights = vi.fn(async () => {
      throw new Error('rate limited');
    });
    d.creativeRepo.listByConnection = vi.fn(async () => [{ id: 'creative-9', externalAdId: 'ad-1' }] as never);
    const result = await new SyncAdInsightsService(d as never).syncBreakdowns({ connectionId: 'conn-1', windowDays: 3 });
    expect(result).toMatchObject({ hourly: 'OK', country: 'FAILED', error: expect.stringContaining('rate limited') });
  });

  it('skips both for a platform without breakdowns or an unknown connection', async () => {
    const d = breakdownDeps();
    delete d.insights.fetchHourlyInsights;
    delete d.insights.fetchCountryInsights;
    const svc = new SyncAdInsightsService(d as never);
    expect(await svc.syncBreakdowns({ connectionId: 'conn-1', windowDays: 3 })).toEqual({
      connectionId: 'conn-1',
      hourly: 'SKIPPED',
      country: 'SKIPPED',
    });
    expect(await svc.syncBreakdowns({ connectionId: 'nope', windowDays: 3 })).toEqual({
      connectionId: 'nope',
      hourly: 'SKIPPED',
      country: 'SKIPPED',
    });
  });
});

describe('SyncAdInsightsService.syncBreakdowns chunks', () => {
  const tz = 'America/Los_Angeles';
  const svcFor = (d: ReturnType<typeof breakdownDeps>) => {
    d.creativeRepo.listByConnection = vi.fn(async () => [{ id: 'creative-9', externalAdId: 'ad-1' }] as never);
    return new SyncAdInsightsService(d as never);
  };

  it('fetches the window in chunks of BREAKDOWN_CHUNK_DAYS days, newest first, each with its own window', async () => {
    const d = breakdownDeps();
    const result = await svcFor(d).syncBreakdowns({ connectionId: 'conn-1', windowDays: 16 });

    expect(BREAKDOWN_CHUNK_DAYS).toBe(7);
    expect(result).toEqual({ connectionId: 'conn-1', hourly: 'OK', country: 'OK' });
    const ranges = (d.insights.fetchHourlyInsights.mock.calls as Array<[{ start: string; end: string }]>).map(([i]) => [i.start, i.end]);
    expect(ranges).toEqual([
      ['2026-09-06', '2026-09-12'],
      ['2026-08-30', '2026-09-05'],
      ['2026-08-28', '2026-08-29'],
    ]);
    expect(d.hourlyRepo.replaceWindow.mock.calls.map(([w]: any) => [w.from, w.to])).toEqual([
      [localDayStartUtc('2026-09-06', tz), localDayStartUtc('2026-09-13', tz)],
      [localDayStartUtc('2026-08-30', tz), localDayStartUtc('2026-09-06', tz)],
      [localDayStartUtc('2026-08-28', tz), localDayStartUtc('2026-08-30', tz)],
    ]);
    expect(d.countryRepo.replaceWindow.mock.calls.map(([w]: any) => [w.start, w.end])).toEqual([
      ['2026-09-06', '2026-09-12'],
      ['2026-08-30', '2026-09-05'],
      ['2026-08-28', '2026-08-29'],
    ]);
  });

  it('clears only a failing chunk, keeps going, and reports FAILED with the first error and every chunk error', async () => {
    const d = breakdownDeps();
    d.insights.fetchCountryInsights = vi.fn(async (input: { start: string }) => {
      if (input.start === '2026-08-30') return { rows: [countryRow()], truncated: true };
      if (input.start === '2026-08-28') throw new Error('rate limited');
      return { rows: [countryRow({ date: input.start })], truncated: false };
    });
    const result = await svcFor(d).syncBreakdowns({ connectionId: 'conn-1', windowDays: 16 });

    expect(result).toMatchObject({ hourly: 'OK', country: 'FAILED', error: 'country: hit the page cap' });
    expect(result.chunkErrors).toEqual([
      { start: '2026-08-30', end: '2026-09-05', error: 'country: hit the page cap' },
      { start: '2026-08-28', end: '2026-08-29', error: 'country: rate limited' },
    ]);
    const writes = d.countryRepo.replaceWindow.mock.calls.map(([w]: any) => [w.start, w.end, w.rows.length]);
    expect(writes).toEqual([
      ['2026-09-06', '2026-09-12', 1],
      ['2026-08-30', '2026-09-05', 0],
      ['2026-08-28', '2026-08-29', 0],
    ]);
    expect(d.hourlyRepo.replaceWindow).toHaveBeenCalledTimes(3);
  });

  it('leaves the most recent skipRecentDays days alone', async () => {
    const d = breakdownDeps();
    const svc = svcFor(d);
    await svc.syncBreakdowns({ connectionId: 'conn-1', windowDays: 10, skipRecentDays: SYNC_WINDOW_DAYS });
    const ranges = (d.insights.fetchCountryInsights.mock.calls as Array<[{ start: string; end: string }]>).map(([i]) => [i.start, i.end]);
    expect(ranges).toEqual([['2026-09-03', '2026-09-09']]);

    const e = breakdownDeps();
    expect(await svcFor(e).syncBreakdowns({ connectionId: 'conn-1', windowDays: 3, skipRecentDays: 3 })).toEqual({
      connectionId: 'conn-1',
      hourly: 'SKIPPED',
      country: 'SKIPPED',
    });
    expect(e.insights.fetchCountryInsights).not.toHaveBeenCalled();
  });
});

describe('SyncAdInsightsService.syncConnection without breakdowns', () => {
  it('syncs daily metrics only when breakdowns is false', async () => {
    const d = breakdownDeps();
    const result = await new SyncAdInsightsService(d as never).syncConnection({ connectionId: 'conn-1', windowDays: 30, breakdowns: false });
    expect(result.status).toBe('OK');
    expect(d.metricRepo.upsertMany).toHaveBeenCalled();
    expect(d.insights.fetchHourlyInsights).not.toHaveBeenCalled();
    expect(d.insights.fetchCountryInsights).not.toHaveBeenCalled();
  });

  it('still runs breakdowns in syncAll', async () => {
    const d = breakdownDeps();
    await new SyncAdInsightsService(d as never).syncAll();
    expect(d.insights.fetchHourlyInsights).toHaveBeenCalled();
    expect(d.insights.fetchCountryInsights).toHaveBeenCalled();
  });
});

describe('SyncAdInsightsService thumbnails', () => {
  const creative = { creativeExternalId: 'cr-1', format: 'image', headline: 'H', body: 'B', thumbnailSourceUrl: 'https://cdn/t.jpg' };
  const withTransfer = (d: ReturnType<typeof deps>, uploader: unknown = vi.fn(async () => 'key')) => {
    Object.assign(d.creativeRepo, {
      listThumbnailCandidates: vi.fn(async () => [
        { id: 'creative-1', connectionId: 'conn-1', externalAdId: 'ad-1', creativeExternalId: 'cr-1', thumbnailSourceUrl: 'https://cdn/t.jpg' },
      ]),
      saveThumbnail: vi.fn(async () => {}),
    });
    (d as any).uploadThumbnail = vi.fn(async () => uploader);
    return d as any;
  };

  it('passes the creative of any row of the ad, and undefined when none has one', async () => {
    const d = deps();
    d.insights.fetchAdInsights = vi.fn(async () => ({
      rows: [
        insightRow({ date: '2026-09-11', creative: { ...creative, creativeExternalId: null } }),
        insightRow({ date: '2026-09-12', creative }),
        insightRow({ externalAdId: 'ad-2' }),
      ],
      truncated: false,
    }));
    await new SyncAdInsightsService(d as never).syncConnection({ connectionId: 'conn-1', windowDays: SYNC_WINDOW_DAYS });
    const [, , rows] = d.creativeRepo.upsertMany.mock.calls[0] as [string, string, any[]];
    expect(rows.find((r) => r.externalAdId === 'ad-1').creative).toEqual(creative);
    expect(rows.find((r) => r.externalAdId === 'ad-2').creative).toBeUndefined();
  });

  it('transfers once per syncAll, after all connections', async () => {
    const d = withTransfer(deps());
    d.listConnections = vi.fn(async () => [
      { id: 'conn-1', platform: 'META', externalAccountId: 'a', reportingTimezone: 'UTC' },
      { id: 'conn-2', platform: 'META', externalAccountId: 'b', reportingTimezone: 'UTC' },
    ]);
    const summary = await new SyncAdInsightsService(d).syncAll();
    expect(summary).toEqual({ connections: 2, ok: 2, failed: 0, skipped: 0 });
    expect(d.uploadThumbnail).toHaveBeenCalledTimes(1);
    expect(d.creativeRepo.listThumbnailCandidates).toHaveBeenCalledTimes(1);
    expect(d.logger.info).toHaveBeenCalledWith('ads.insights thumbnails', { uploaded: 1, failed: 0, skipped: 0 });
  });

  it('keeps the summary when the uploader resolver throws', async () => {
    const d = deps();
    (d as any).uploadThumbnail = () => {
      throw new Error('storage down');
    };
    const summary = await new SyncAdInsightsService(d as never).syncAll();
    expect(summary).toEqual({ connections: 1, ok: 1, failed: 0, skipped: 0 });
    expect(d.logger.warn).toHaveBeenCalledWith('ads.insights thumbnail transfer failed', { error: expect.any(Error) });
  });

  it('never transfers from syncConnection', async () => {
    const d = withTransfer(deps());
    await new SyncAdInsightsService(d).syncConnection({ connectionId: 'conn-1', windowDays: 30, breakdowns: false });
    expect(d.uploadThumbnail).not.toHaveBeenCalled();
  });
});

describe('SyncAdInsightsService.syncActive', () => {
  const connections = (): SyncableConnection[] => [
    { id: 'spending', platform: 'META', externalAccountId: 'a', reportingTimezone: 'UTC' },
    { id: 'idle', platform: 'META', externalAccountId: 'b', reportingTimezone: 'UTC' },
  ];

  it('syncs only accounts that spent since the lookback date, over today and yesterday', async () => {
    const d = deps();
    d.listConnections = vi.fn(async () => connections());
    d.listSpendingConnectionIds = vi.fn(async () => ['spending']);

    const summary = await new SyncAdInsightsService(d as never).syncActive();

    expect(summary).toMatchObject({ connections: 1, ok: 1, failed: 0 });
    expect(d.listSpendingConnectionIds).toHaveBeenCalledWith('2026-09-10');
    expect(d.insights.fetchAdInsights).toHaveBeenCalledTimes(1);
    expect(d.insights.fetchAdInsights).toHaveBeenCalledWith(expect.objectContaining({ externalAccountId: 'a', start: '2026-09-11', end: '2026-09-12' }));
    expect(ACTIVE_SYNC_WINDOW_DAYS).toBe(2);
  });

  it('skips thumbnail transfer', async () => {
    const d = deps();
    const uploadThumbnail = vi.fn(async () => null);
    const summary = await new SyncAdInsightsService({ ...d, uploadThumbnail } as never).syncActive();
    expect(summary.ok).toBe(1);
    expect(uploadThumbnail).not.toHaveBeenCalled();
  });

  it('syncs the least recently synced accounts first', async () => {
    const d = deps();
    d.listConnections = vi.fn(async () => [
      { id: 'fresh', platform: 'META', externalAccountId: 'fresh', reportingTimezone: 'UTC', lastSyncedAt: new Date('2026-09-12T10:00:00Z') },
      { id: 'never', platform: 'META', externalAccountId: 'never', reportingTimezone: 'UTC', lastSyncedAt: null },
      { id: 'stale', platform: 'META', externalAccountId: 'stale', reportingTimezone: 'UTC', lastSyncedAt: new Date('2026-09-12T08:00:00Z') },
    ]);
    d.listSpendingConnectionIds = vi.fn(async () => ['fresh', 'never', 'stale']);
    await new SyncAdInsightsService(d as never).syncActive();
    expect(d.insights.fetchAdInsights.mock.calls.map((c: any[]) => c[0].externalAccountId)).toEqual(['never', 'stale', 'fresh']);
  });

  it('starts no account once the budget is spent and counts the rest as skipped', async () => {
    const d = deps();
    d.listConnections = vi.fn(async () => connections());
    d.listSpendingConnectionIds = vi.fn(async () => ['spending', 'idle']);
    const summary = await new SyncAdInsightsService(d as never).syncActive({ budgetMs: 0 });
    expect(summary).toEqual({ connections: 2, ok: 0, failed: 0, skipped: 2 });
    expect(d.insights.fetchAdInsights).not.toHaveBeenCalled();
  });

  it('reports an empty run and syncs nothing when the spending lookup fails', async () => {
    const d = deps();
    d.listSpendingConnectionIds = vi.fn(async () => {
      throw new Error('db down');
    });
    const summary = await new SyncAdInsightsService(d as never).syncActive();
    expect(summary).toEqual({ connections: 0, ok: 0, failed: 0, skipped: 0 });
    expect(d.insights.fetchAdInsights).not.toHaveBeenCalled();
    expect(d.logger.error).toHaveBeenCalled();
  });
});
