import { buildPageIndex, matchPath } from '../domain/services/url-attribution';
import { localDayStartUtc, localHourToUtc } from '../domain/local-time';
import type {
  AdCountryMetricRepositoryPort,
  AdCreativeRepositoryPort,
  AdDailyMetricRepositoryPort,
  AdHourlyMetricRepositoryPort,
  AdInsightRow,
  AdInsightsFetchInput,
  AdInsightsPort,
  AdSyncRunRepositoryPort,
  CountryMetricInsert,
  CreativeUpsert,
  DailyMetricUpsert,
  HourlyMetricInsert,
} from './ports/outbound';

// Platforms keep revising the current day's numbers for a while, so every run re-pulls the last
// three account-local days and upserts over what is already stored.
export const SYNC_WINDOW_DAYS = 3;
export const BACKFILL_DAYS = 30;
export const ACCOUNT_CONCURRENCY = 3;
// The per-run breakdown window of syncConnection. Older history comes from the breakdown
// backfill CLI through syncBreakdowns, which walks any window in BREAKDOWN_CHUNK_DAYS chunks.
export const BREAKDOWN_SYNC_MAX_DAYS = 7;
// Keeps one breakdown request under the platforms' page caps (Meta 40x500, TikTok 40x200 rows).
export const BREAKDOWN_CHUNK_DAYS = 7;

export interface SyncableConnection {
  id: string;
  platform: string;
  externalAccountId: string;
  reportingTimezone: string | null;
}

interface LoggerLike {
  info(msg: string, meta?: Record<string, unknown>): void;
  warn(msg: string, meta?: Record<string, unknown>): void;
  error(msg: string, meta?: Record<string, unknown>): void;
}

export interface SyncDeps {
  creativeRepo: AdCreativeRepositoryPort;
  metricRepo: AdDailyMetricRepositoryPort;
  hourlyRepo: AdHourlyMetricRepositoryPort;
  countryRepo: AdCountryMetricRepositoryPort;
  syncRunRepo: AdSyncRunRepositoryPort;
  insightsFor(platform: string): AdInsightsPort | null;
  listConnections(): Promise<SyncableConnection[]>;
  accessTokenFor(connectionId: string): Promise<{ accessToken: string; developerToken?: string; loginCustomerId?: string }>;
  loadPages(): Promise<Array<{ id: string; slug: string; hosts?: string[] }>>;
  loadFunnels(): Promise<Array<{ id: string; steps: unknown }>>;
  // externalAdId -> the funnel most of its visitors actually landed on, read from the ad_id in
  // their landing URLs. Wins over the destination URL, which platforms often omit or keep stale.
  loadLandingFunnels?(): Promise<Map<string, string>>;
  saveAccountTimezone(connectionId: string, timezone: string): Promise<void>;
  // Stamps AdAccountConnection.lastInsightsSyncAt so the UI can say how fresh a number is.
  markSynced(connectionId: string, at: Date): Promise<void>;
  // YYYY-MM-DD "today" in the given IANA zone.
  today(timezone: string | null): string;
  logger: LoggerLike;
}

export interface ConnectionSyncResult {
  connectionId: string;
  status: 'OK' | 'FAILED' | 'SKIPPED';
  adsFetched: number;
  daysUpserted: number;
  truncated: boolean;
  error?: string;
}

export type BreakdownStatus = 'OK' | 'FAILED' | 'SKIPPED';

export interface BreakdownChunkError {
  start: string;
  end: string;
  error: string;
}

export interface BreakdownSyncResult {
  connectionId: string;
  hourly: BreakdownStatus;
  country: BreakdownStatus;
  error?: string;
  chunkErrors?: BreakdownChunkError[];
}

function mergeStatus(a: BreakdownStatus, b: BreakdownStatus): BreakdownStatus {
  if (a === 'FAILED' || b === 'FAILED') return 'FAILED';
  if (a === 'OK' || b === 'OK') return 'OK';
  return 'SKIPPED';
}

type Credentials = { accessToken: string; developerToken?: string; loginCustomerId?: string };

interface BreakdownMetrics {
  currency: string;
  spendMinor: number;
  impressions: number;
  clicks: number;
  linkClicks: number | null;
}

class BreakdownIncomplete extends Error {}

// Rows sharing a unique key (e.g. several unknown countries normalized to ZZ) are summed so the
// insert cannot violate the unique index. Different currencies are never summed.
function aggregateByKey<T extends BreakdownMetrics>(rows: T[], keyOf: (row: T) => string): T[] {
  const byKey = new Map<string, T>();
  for (const row of rows) {
    const key = keyOf(row);
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, { ...row });
      continue;
    }
    if (prev.currency !== row.currency) {
      throw new BreakdownIncomplete(`rows for one key reported in different currencies (${prev.currency}, ${row.currency})`);
    }
    prev.spendMinor += row.spendMinor;
    prev.impressions += row.impressions;
    prev.clicks += row.clicks;
    prev.linkClicks = prev.linkClicks === null && row.linkClicks === null ? null : (prev.linkClicks ?? 0) + (row.linkClicks ?? 0);
  }
  return [...byKey.values()];
}

export interface SyncSummary {
  connections: number;
  ok: number;
  failed: number;
  skipped: number;
}

function shiftDate(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const base = Date.UTC(y, m - 1, d);
  return new Date(base + deltaDays * 86_400_000).toISOString().slice(0, 10);
}

function maxDate(a: string, b: string): string {
  return a > b ? a : b;
}

export class SyncAdInsightsService {
  constructor(private readonly deps: SyncDeps) {}

  async syncAll(input: { windowDays?: number } = {}): Promise<SyncSummary> {
    const windowDays = input.windowDays ?? SYNC_WINDOW_DAYS;

    let connections: SyncableConnection[];
    try {
      connections = await this.deps.listConnections();
    } catch (err) {
      // Nothing to isolate per-account here: we could not even enumerate the accounts. Report an
      // empty sweep instead of letting this reject out of whatever cron/job runner called us.
      this.deps.logger.error('ads.insights sweep failed to list connections', { error: err });
      return { connections: 0, ok: 0, failed: 0, skipped: 0 };
    }

    const summary: SyncSummary = { connections: connections.length, ok: 0, failed: 0, skipped: 0 };

    for (let i = 0; i < connections.length; i += ACCOUNT_CONCURRENCY) {
      const slice = connections.slice(i, i + ACCOUNT_CONCURRENCY);
      // allSettled, not all: syncResolved already carries its own error boundary, but this is a
      // second, independent guard so a future edit to that boundary cannot take the whole sweep
      // down with one rejecting account.
      const settled = await Promise.allSettled(slice.map((c) => this.syncResolved(c, windowDays, true)));
      for (let idx = 0; idx < settled.length; idx += 1) {
        const outcome = settled[idx];
        const result: ConnectionSyncResult =
          outcome.status === 'fulfilled'
            ? outcome.value
            : this.toEscapedFailure(slice[idx], outcome.reason);
        if (result.status === 'OK') summary.ok += 1;
        else if (result.status === 'FAILED') summary.failed += 1;
        else summary.skipped += 1;
      }
    }

    this.deps.logger.info('ads.insights sweep complete', { ...summary });
    return summary;
  }

  // breakdowns: false syncs daily metrics only (first-connect backfill); the hourly sweep and the
  // breakdown CLI fill the hourly and country rows.
  async syncConnection(input: { connectionId: string; windowDays: number; breakdowns?: boolean }): Promise<ConnectionSyncResult> {
    let connections: SyncableConnection[];
    try {
      connections = await this.deps.listConnections();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.deps.logger.error('ads.insights failed to resolve connection for sync', {
        connectionId: input.connectionId,
        error: err,
      });
      return { connectionId: input.connectionId, status: 'FAILED', adsFetched: 0, daysUpserted: 0, truncated: false, error: message };
    }

    const connection = connections.find((c) => c.id === input.connectionId);
    if (!connection) {
      return { connectionId: input.connectionId, status: 'SKIPPED', adsFetched: 0, daysUpserted: 0, truncated: false };
    }

    return this.syncResolved(connection, input.windowDays, input.breakdowns ?? true);
  }

  // Everything that can reject for a single already-resolved account lives inside this one
  // boundary, including the run-row creation, so one account's transient failure (e.g. the DB
  // rejecting syncRunRepo.start) turns into a FAILED result instead of an unhandled rejection
  // that would abort the whole batch in syncAll's Promise.allSettled.
  private async syncResolved(connection: SyncableConnection, windowDays: number, breakdowns: boolean): Promise<ConnectionSyncResult> {
    const port = this.deps.insightsFor(connection.platform);
    if (!port) {
      // Bing has OAuth and conversions but no insights adapter; skipping is expected, not an error,
      // and no run row is written since AdSyncRunRepositoryPort has no SKIPPED status to record.
      return { connectionId: connection.id, status: 'SKIPPED', adsFetched: 0, daysUpserted: 0, truncated: false };
    }

    let runId: string | null = null;
    try {
      const end = this.deps.today(connection.reportingTimezone);
      const start = shiftDate(end, -(windowDays - 1));
      runId = await this.deps.syncRunRepo.start({
        connectionId: connection.id,
        windowStart: start,
        windowEnd: end,
      });

      const creds = await this.deps.accessTokenFor(connection.id);

      let reportingTimezone = connection.reportingTimezone;
      if (!reportingTimezone) {
        reportingTimezone = await port.fetchAccountTimezone({
          accessToken: creds.accessToken,
          externalAccountId: connection.externalAccountId,
          developerToken: creds.developerToken,
        });
        if (reportingTimezone) await this.deps.saveAccountTimezone(connection.id, reportingTimezone);
      }

      const { rows, truncated: fetchTruncated } = await port.fetchAdInsights({
        accessToken: creds.accessToken,
        externalAccountId: connection.externalAccountId,
        start,
        end,
        developerToken: creds.developerToken,
        loginCustomerId: creds.loginCustomerId,
      });
      // Mutable: the creativeId-drop guard below can also mark this account's numbers
      // undercounted, on top of whatever the fetch itself already reported.
      let truncated = fetchTruncated;

      if (truncated) {
        this.deps.logger.warn('ads.insights hit the page cap; this account is undercounted', {
          connectionId: connection.id,
          platform: connection.platform,
        });
      }

      const [pages, funnels, landing] = await Promise.all([
        this.deps.loadPages(),
        this.deps.loadFunnels(),
        this.deps.loadLandingFunnels?.() ?? Promise.resolve(new Map<string, string>()),
      ]);
      const index = buildPageIndex(pages, funnels);

      const creatives = this.toCreativeUpserts(rows, index, landing);
      const idByExternalId = await this.deps.creativeRepo.upsertMany(
        connection.id,
        connection.platform,
        creatives,
      );
      await this.applyLandingToIdleCreatives(connection.id, idByExternalId, landing);

      const metrics: DailyMetricUpsert[] = [];
      let droppedMetrics = 0;
      for (const r of rows) {
        const creativeId = idByExternalId.get(r.externalAdId);
        if (!creativeId) {
          droppedMetrics += 1;
          continue;
        }
        metrics.push({
          creativeId,
          date: r.date,
          currency: r.currency,
          spendMinor: r.spendMinor,
          impressions: r.impressions,
          clicks: r.clicks,
          linkClicks: r.linkClicks,
          conversions: r.conversions,
          initiateCheckout: r.initiateCheckout,
          conversionValueMinor: r.conversionValueMinor,
        });
      }
      if (droppedMetrics > 0) {
        // No persisted creative row for this externalAdId means its metric rows have nowhere to
        // attach and are silently unpersisted otherwise -- as loud as the page-cap truncation above.
        truncated = true;
        this.deps.logger.warn('ads.insights dropped metric rows with no matching persisted creative', {
          connectionId: connection.id,
          platform: connection.platform,
          droppedMetrics,
        });
      }
      const daysUpserted = await this.deps.metricRepo.upsertMany(metrics);

      await this.deps.markSynced(connection.id, new Date());

      const breakdownResult = breakdowns
        ? await this.runBreakdowns(
            { ...connection, reportingTimezone },
            port,
            creds,
            maxDate(start, shiftDate(end, -(BREAKDOWN_SYNC_MAX_DAYS - 1))),
            end,
            idByExternalId,
          )
        : null;

      await this.deps.syncRunRepo.finish({
        runId,
        status: 'OK',
        adsFetched: creatives.length,
        daysUpserted,
        truncated,
        ...(breakdownResult?.error ? { breakdownError: breakdownResult.error } : {}),
      });

      return {
        connectionId: connection.id,
        status: 'OK',
        adsFetched: creatives.length,
        daysUpserted,
        truncated,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.deps.logger.error('ads.insights sync failed for one account', {
        connectionId: connection.id,
        platform: connection.platform,
        error: err,
      });
      // runId is null when syncRunRepo.start itself is what rejected; there is no row to close.
      if (runId) {
        try {
          await this.deps.syncRunRepo.finish({
            runId,
            status: 'FAILED',
            adsFetched: 0,
            daysUpserted: 0,
            truncated: false,
            error: message,
          });
        } catch (finishErr) {
          this.deps.logger.error('ads.insights failed to record the FAILED run', {
            connectionId: connection.id,
            error: finishErr,
          });
        }
      }
      return {
        connectionId: connection.id,
        status: 'FAILED',
        adsFetched: 0,
        daysUpserted: 0,
        truncated: false,
        error: message,
      };
    }
  }

  // Runs only the hourly and country breakdowns for one connection, mapping ads through the
  // creatives already persisted for it. Used by the breakdown backfill. The window is walked in
  // BREAKDOWN_CHUNK_DAYS chunks, newest first; each chunk is all or nothing on its own, so a
  // failing chunk clears only its own days.
  // Rows for ads with no persisted creative are dropped (logged) instead of failing the chunk. skipRecentDays leaves the newest days to the sweep.
  async syncBreakdowns(input: { connectionId: string; windowDays: number; skipRecentDays?: number }): Promise<BreakdownSyncResult> {
    const skipped: BreakdownSyncResult = { connectionId: input.connectionId, hourly: 'SKIPPED', country: 'SKIPPED' };
    try {
      const connection = (await this.deps.listConnections()).find((c) => c.id === input.connectionId);
      if (!connection) return skipped;
      const port = this.deps.insightsFor(connection.platform);
      if (!port || (!port.fetchHourlyInsights && !port.fetchCountryInsights)) return skipped;

      const today = this.deps.today(connection.reportingTimezone);
      const start = shiftDate(today, -(input.windowDays - 1));
      const end = shiftDate(today, -(input.skipRecentDays ?? 0));
      if (end < start) return skipped;
      const creds = await this.deps.accessTokenFor(connection.id);
      const creatives = await this.deps.creativeRepo.listByConnection(connection.id);
      const idByExternalId = new Map(creatives.map((c) => [c.externalAdId, c.id]));

      const total: BreakdownSyncResult = { ...skipped };
      const chunkErrors: BreakdownChunkError[] = [];
      for (let chunkEnd = end; chunkEnd >= start; chunkEnd = shiftDate(chunkEnd, -BREAKDOWN_CHUNK_DAYS)) {
        const chunkStart = maxDate(start, shiftDate(chunkEnd, -(BREAKDOWN_CHUNK_DAYS - 1)));
        const chunk = await this.runBreakdowns(connection, port, creds, chunkStart, chunkEnd, idByExternalId, 'drop');
        total.hourly = mergeStatus(total.hourly, chunk.hourly);
        total.country = mergeStatus(total.country, chunk.country);
        if (chunk.error) {
          total.error ??= chunk.error;
          chunkErrors.push({ start: chunkStart, end: chunkEnd, error: chunk.error });
        }
      }
      return chunkErrors.length > 0 ? { ...total, chunkErrors } : total;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.deps.logger.error('ads.insights breakdown sync failed for one account', {
        connectionId: input.connectionId,
        error: err,
      });
      return { connectionId: input.connectionId, hourly: 'FAILED', country: 'FAILED', error: message };
    }
  }

  // Each breakdown is all or nothing: a failed, capped or incomplete fetch clears that
  // breakdown's window for the connection instead of leaving a partial or stale set.
  // Never throws, so the daily sync it follows always stands.
  private async runBreakdowns(
    connection: SyncableConnection,
    port: AdInsightsPort,
    creds: Credentials,
    start: string,
    end: string,
    idByExternalId: Map<string, string>,
    onMissingCreative: 'fail' | 'drop' = 'fail',
  ): Promise<BreakdownSyncResult> {
    const fetchInput: AdInsightsFetchInput = {
      accessToken: creds.accessToken,
      externalAccountId: connection.externalAccountId,
      start,
      end,
      developerToken: creds.developerToken,
      loginCustomerId: creds.loginCustomerId,
    };
    const creativeIds = new Map(idByExternalId);
    let creativesLoaded = false;
    const resolveCreatives = async (externalAdIds: string[]): Promise<void> => {
      if (creativesLoaded || externalAdIds.every((id) => creativeIds.has(id))) return;
      creativesLoaded = true;
      for (const c of await this.deps.creativeRepo.listByConnection(connection.id)) {
        if (!creativeIds.has(c.externalAdId)) creativeIds.set(c.externalAdId, c.id);
      }
    };
    const withCreatives = <T extends { externalAdId: string }>(kind: string, rows: T[]): { rows: T[]; ids: string[] } => {
      const kept = rows.filter((r) => creativeIds.has(r.externalAdId));
      const missing = rows.length - kept.length;
      if (missing > 0) {
        if (onMissingCreative === 'fail') throw new BreakdownIncomplete(`${kind} has ${missing} rows with no persisted creative`);
        this.deps.logger.warn('ads.insights dropped breakdown rows with no persisted creative', {
          connectionId: connection.id,
          breakdown: kind,
          dropped: missing,
        });
      }
      return { rows: kept, ids: kept.map((r) => creativeIds.get(r.externalAdId)!) };
    };

    const dropOutsideWindow = <T>(kind: string, rows: T[], inside: (row: T) => boolean): T[] => {
      const kept = rows.filter(inside);
      if (kept.length < rows.length) {
        this.deps.logger.warn('ads.insights dropped breakdown rows outside the window', {
          connectionId: connection.id,
          breakdown: kind,
          dropped: rows.length - kept.length,
        });
      }
      return kept;
    };

    const result: BreakdownSyncResult = { connectionId: connection.id, hourly: 'SKIPPED', country: 'SKIPPED' };
    const fail = (kind: 'hourly' | 'country', err: unknown) => {
      const message = `${kind}: ${err instanceof Error ? err.message : String(err)}`;
      result[kind] = 'FAILED';
      result.error ??= message;
      this.deps.logger.warn('ads.insights breakdown failed; its window is cleared', {
        connectionId: connection.id,
        platform: connection.platform,
        breakdown: kind,
        error: message,
      });
    };

    const tz = connection.reportingTimezone;
    if (port.fetchHourlyInsights && !tz) {
      this.deps.logger.warn('ads.insights skipped the hourly breakdown: account timezone unknown', {
        connectionId: connection.id,
        platform: connection.platform,
      });
    } else if (port.fetchHourlyInsights && tz) {
      // Computed inside the guard: an invalid IANA zone throws here and must stay a breakdown failure.
      let window: { connectionId: string; from: Date; to: Date } | null = null;
      try {
        const from = localDayStartUtc(start, tz);
        const to = localDayStartUtc(shiftDate(end, 1), tz);
        window = { connectionId: connection.id, from, to };
        const { rows: fetched, truncated } = await port.fetchHourlyInsights(fetchInput);
        if (truncated) throw new BreakdownIncomplete('hit the page cap');
        const located = fetched.map((r) => ({ ...r, hourStart: localHourToUtc(r.date, r.hour, tz) }));
        const inWindow = dropOutsideWindow('hourly', located, (r) => r.hourStart >= from && r.hourStart < to);
        await resolveCreatives(inWindow.map((r) => r.externalAdId));
        const { rows, ids } = withCreatives('hourly', inWindow);
        const inserts: HourlyMetricInsert[] = rows.map((r, i) => ({
          creativeId: ids[i],
          hourStart: r.hourStart,
          currency: r.currency,
          spendMinor: r.spendMinor,
          impressions: r.impressions,
          clicks: r.clicks,
          linkClicks: r.linkClicks,
        }));
        await this.deps.hourlyRepo.replaceWindow({
          ...window,
          rows: aggregateByKey(inserts, (r) => `${r.creativeId}|${r.hourStart.toISOString()}`),
        });
        result.hourly = 'OK';
      } catch (err) {
        fail('hourly', err);
        const cleared = window;
        if (cleared) {
          await this.clearWindow(connection.id, 'hourly', () => this.deps.hourlyRepo.replaceWindow({ ...cleared, rows: [] }));
        }
      }
    }

    if (port.fetchCountryInsights) {
      const window = { connectionId: connection.id, start, end };
      try {
        const { rows: fetched, truncated } = await port.fetchCountryInsights(fetchInput);
        if (truncated) throw new BreakdownIncomplete('hit the page cap');
        const inWindow = dropOutsideWindow('country', fetched, (r) => r.date >= start && r.date <= end);
        await resolveCreatives(inWindow.map((r) => r.externalAdId));
        const { rows, ids } = withCreatives('country', inWindow);
        const inserts: CountryMetricInsert[] = rows.map((r, i) => ({
          creativeId: ids[i],
          date: r.date,
          country: r.country,
          currency: r.currency,
          spendMinor: r.spendMinor,
          impressions: r.impressions,
          clicks: r.clicks,
          linkClicks: r.linkClicks,
        }));
        await this.deps.countryRepo.replaceWindow({
          ...window,
          rows: aggregateByKey(inserts, (r) => `${r.creativeId}|${r.date}|${r.country}`),
        });
        result.country = 'OK';
      } catch (err) {
        fail('country', err);
        await this.clearWindow(connection.id, 'country', () => this.deps.countryRepo.replaceWindow({ ...window, rows: [] }));
      }
    }

    return result;
  }

  private async clearWindow(connectionId: string, kind: string, clear: () => Promise<number>): Promise<void> {
    try {
      await clear();
    } catch (err) {
      this.deps.logger.error('ads.insights failed to clear a failed breakdown window', { connectionId, breakdown: kind, error: err });
    }
  }

  private toEscapedFailure(connection: SyncableConnection, reason: unknown): ConnectionSyncResult {
    const message = reason instanceof Error ? reason.message : String(reason);
    this.deps.logger.error('ads.insights sync rejected past its own error boundary', {
      connectionId: connection.id,
      platform: connection.platform,
      error: reason,
    });
    return { connectionId: connection.id, status: 'FAILED', adsFetched: 0, daysUpserted: 0, truncated: false, error: message };
  }

  // Creatives outside this sync window are not re-upserted, so their landing funnel is applied
  // here; otherwise older date ranges would keep reporting the URL-based guess.
  private async applyLandingToIdleCreatives(
    connectionId: string,
    synced: Map<string, string>,
    landing: Map<string, string>,
  ): Promise<void> {
    if (landing.size === 0) return;
    for (const c of await this.deps.creativeRepo.listByConnection(connectionId)) {
      if (synced.has(c.externalAdId)) continue;
      const funnelId = landing.get(c.externalAdId);
      if (funnelId && funnelId !== c.autoFunnelId) await this.deps.creativeRepo.setAutoFunnel(c.id, funnelId);
    }
  }

  private toCreativeUpserts(
    rows: AdInsightRow[],
    index: ReturnType<typeof buildPageIndex>,
    landing: Map<string, string> = new Map(),
  ): CreativeUpsert[] {
    const byAdId = new Map<string, CreativeUpsert>();
    const now = new Date();
    for (const r of rows) {
      if (byAdId.has(r.externalAdId)) continue;
      const m = matchPath(r.destinationUrl, index);
      const landedFunnelId = landing.get(r.externalAdId) ?? null;
      byAdId.set(r.externalAdId, {
        externalAdId: r.externalAdId,
        name: r.name,
        status: r.status,
        campaignExternalId: r.campaignExternalId,
        campaignName: r.campaignName,
        adsetExternalId: r.adsetExternalId,
        adsetName: r.adsetName,
        destinationUrl: r.destinationUrl,
        normalizedPath: m.normalizedPath,
        autoFunnelId: landedFunnelId ?? m.funnelId,
        matchState: landedFunnelId ? 'MATCHED' : m.state,
        lastSeenAt: now,
      });
    }
    return [...byAdId.values()];
  }
}
