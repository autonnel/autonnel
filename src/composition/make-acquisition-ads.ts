import { createLogger } from '@/lib/logger';
import { getBasePrisma } from '@/lib/db';
import { uploadFromUrl } from '@/lib/s3';
import { getStorageContext } from '@/lib/config/storage';
import { getCurrentTenantId } from '@/lib/tenant/context';
import { registerJobHandler } from './make-platform';
import { getAdsOAuthApp, canonicalAdsPlatform, type AdsAppPlatform } from '@/lib/config/ads-apps';
import { WorkersTokenCipher } from '@/modules/acquisition-ads/infra/crypto/workers-token-cipher';
import { tokenCipherKeyBytes } from '@/modules/acquisition-ads/infra/crypto/token-cipher-key';
import { RecordConversionService } from '@/modules/acquisition-ads/application/record-conversion.service';
import { DispatchPostbackService } from '@/modules/acquisition-ads/application/dispatch-postback.service';
import { CaptureAttributionService } from '@/modules/acquisition-ads/application/capture-attribution.service';
import { StartAdConnectionService } from '@/modules/acquisition-ads/application/start-ad-connection.service';
import { CompleteAdConnectionService } from '@/modules/acquisition-ads/application/complete-ad-connection.service';
import { CreateTokenConnectionService } from '@/modules/acquisition-ads/application/create-token-connection.service';
import { UpdateTokenConnectionService } from '@/modules/acquisition-ads/application/update-token-connection.service';
import { RetrySweepService } from '@/modules/acquisition-ads/application/retry-sweep.service';
import { ConfigureEventMappingService } from '@/modules/acquisition-ads/application/configure-event-mapping.service';
import { RediscoverAdAccountsService } from '@/modules/acquisition-ads/application/rediscover-ad-accounts.service';
import { RefreshConnectionTokensService } from '@/modules/acquisition-ads/application/refresh-connection-tokens.service';
import { SyncAdInsightsService, type SyncableConnection } from '@/modules/acquisition-ads/application/sync-ad-insights.service';
import { AssignAdFunnelService } from '@/modules/acquisition-ads/application/assign-ad-funnel.service';
import { PrismaConnectionRepository } from '@/modules/acquisition-ads/infra/prisma/connection.repository';
import { PrismaPostbackRepository } from '@/modules/acquisition-ads/infra/prisma/postback.repository';
import { PrismaEventMappingRepository } from '@/modules/acquisition-ads/infra/prisma/mapping.repository';
import { PrismaAttributionStore } from '@/modules/acquisition-ads/infra/prisma/attribution.store';
import { PrismaFunnelBindingRepo } from '@/modules/acquisition-ads/infra/prisma/funnel-binding.repo';
import { PrismaAdCreativeRepository } from '@/modules/acquisition-ads/infra/prisma/creative.repository';
import { PrismaAdDailyMetricRepository } from '@/modules/acquisition-ads/infra/prisma/daily-metric.repository';
import { PrismaAdSyncRunRepository } from '@/modules/acquisition-ads/infra/prisma/sync-run.repository';
import {
  PrismaAdCountryMetricRepository,
  PrismaAdHourlyMetricRepository,
  type BatchTransaction,
} from '@/modules/acquisition-ads/infra/prisma/breakdown-metric.repository';
import { MetaOAuthAdapter } from '@/modules/acquisition-ads/infra/platforms/meta/oauth.adapter';
import { GoogleOAuthAdapter } from '@/modules/acquisition-ads/infra/platforms/google/oauth.adapter';
import { TikTokOAuthAdapter } from '@/modules/acquisition-ads/infra/platforms/tiktok/oauth.adapter';
import { MetaConversionApiAdapter } from '@/modules/acquisition-ads/infra/platforms/meta/conversion-api.adapter';
import { GoogleConversionApiAdapter } from '@/modules/acquisition-ads/infra/platforms/google/conversion-api.adapter';
import { TikTokConversionApiAdapter } from '@/modules/acquisition-ads/infra/platforms/tiktok/conversion-api.adapter';
import { BingConversionApiAdapter } from '@/modules/acquisition-ads/infra/platforms/bing/conversion-api.adapter';
import { MetaInsightsAdapter } from '@/modules/acquisition-ads/infra/platforms/meta/insights.adapter';
import { GoogleAdsInsightsAdapter } from '@/modules/acquisition-ads/infra/platforms/google/insights.adapter';
import { TikTokInsightsAdapter } from '@/modules/acquisition-ads/infra/platforms/tiktok/insights.adapter';
import { MetaAccountDiscoveryAdapter } from '@/modules/acquisition-ads/infra/platforms/meta/discovery.adapter';
import { GoogleAccountDiscoveryAdapter } from '@/modules/acquisition-ads/infra/platforms/google/discovery.adapter';
import { TikTokAccountDiscoveryAdapter } from '@/modules/acquisition-ads/infra/platforms/tiktok/discovery.adapter';
import type { AdInsightsPort, AdInsightsFetchInput, AdAccountDiscoveryPort } from '@/modules/acquisition-ads/application/ports/outbound';
import { loadAttributionPages } from '@/modules/acquisition-ads/infra/prisma/attribution-pages';
import type { PageRef } from '@/modules/acquisition-ads/domain/services/url-attribution';

const logger = createLogger('AcquisitionAds');

// Connections/UI store provider aliases ('FACEBOOK', 'GOOGLE_ADS', 'BING_ADS') while the platform
// adapters key on 'META'/'GOOGLE'/'TIKTOK'/'BING'; normalize so each connection reaches its own
// adapter instead of silently falling through to TikTok.
function canonicalPlatform(platform: string): 'META' | 'GOOGLE' | 'TIKTOK' | 'BING' {
  const p = platform.toUpperCase();
  if (p === 'META' || p === 'FACEBOOK') return 'META';
  if (p === 'GOOGLE' || p === 'GOOGLE_ADS') return 'GOOGLE';
  if (p === 'BING' || p === 'BING_ADS') return 'BING';
  return 'TIKTOK';
}

function bingHasNoOAuth(): never {
  throw new Error('Bing Ads supports token-mode conversions only; there is no OAuth flow');
}

// YYYY-MM-DD "today" in the given IANA zone. Only place in Node allowed to do timezone math:
// it computes a label ("the account's local today"), never an aggregation boundary.
function todayInZone(timezone: string | null): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone || 'UTC',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

export interface AdsDeps {
  prisma: {
    adAccountConnection: any;
    adConversionDestination: any;
    postback: any;
    eventMappingProfile: any;
    adAttributionTouch: any;
    funnelAdConnection: any;
    adCreative: any;
    adDailyMetric: any;
    adHourlyMetric: any;
    adDailyCountryMetric: any;
    adSyncRun: any;
    page: any;
    funnel: any;
  };
  config: { getConfig(key: string, envFallback?: string): Promise<string | undefined> };
  jobQueue: { enqueue(job: { kind: string; idempotencyKey: string; payload: unknown; coalesce?: boolean }): Promise<void> };
  events: { publish(e: { type: string; payload: unknown }): Promise<void> };
  newId: () => string;
  // Batch transaction on the tenant client, so a breakdown's delete and insert commit together.
  transaction?: BatchTransaction;
  // Async because the state is HMAC-signed (Web Crypto) and its single-use nonce is stored in
  // and consumed from the cache.
  decodeState: (state: string) => Promise<{ platform: string; externalAccountId: string }>;
  encodeState: (input: { platform: string }) => Promise<string>;
  clientIdFor: (platform: string) => Promise<string>;
}

const LANDING_LOOKBACK_DAYS = 90;

// For each ad_id seen in landing URLs, the funnel holding the most distinct visitors; ties go to
// the lowest funnel id so repeated syncs agree.
async function queryLandingFunnelsByAdId(tenantId: string): Promise<Map<string, string>> {
  const rows = await getBasePrisma().$queryRawUnsafe<Array<{ adId: string; funnelId: string }>>(
    `SELECT DISTINCT ON (l."adId") l."adId", l."funnelId"
       FROM (
         SELECT substring(e."url" from '[?&]ad_id=([^&#]+)') AS "adId", e."funnelId",
                COUNT(DISTINCT e."visitorId") AS "visitors"
           FROM "user_activity_events" e
           JOIN "funnels" f ON f."id" = e."funnelId" AND f."tenantId" = e."tenantId"
          WHERE e."tenantId" = $1 AND e."kind" = 'page_view'
            AND e."occurredAt" >= now() - make_interval(days => $2)
            AND e."url" ~ '[?&]ad_id=[^&#{]'
          GROUP BY 1, 2
       ) l
      ORDER BY l."adId", l."visitors" DESC, l."funnelId"`,
    tenantId,
    LANDING_LOOKBACK_DAYS,
  );
  return new Map(rows.map((r) => [String(r.adId), String(r.funnelId)]));
}

export async function makeAcquisitionAds(deps: AdsDeps) {
  const rawKeyHex = (await deps.config.getConfig('ads.token_cipher.key', process.env.ADS_TOKEN_CIPHER_KEY)) ?? '';
  const tokenCipher = await WorkersTokenCipher.fromRawKey(tokenCipherKeyBytes(rawKeyHex));

  const connectionRepo = new PrismaConnectionRepository(
    deps.prisma.adAccountConnection,
    deps.prisma.adConversionDestination,
  );
  const postbackRepo = new PrismaPostbackRepository(deps.prisma.postback);
  const mappingRepo = new PrismaEventMappingRepository(deps.prisma.eventMappingProfile);
  const attributionStore = new PrismaAttributionStore(deps.prisma.adAttributionTouch);
  const funnelBindingRepo = new PrismaFunnelBindingRepo(deps.prisma.funnelAdConnection);
  const raw = (sql: string, ...params: unknown[]) => getBasePrisma().$queryRawUnsafe<unknown[]>(sql, ...params);
  const creativeRepo = new PrismaAdCreativeRepository(deps.prisma.adCreative, deps.newId, raw);
  const metricRepo = new PrismaAdDailyMetricRepository(deps.prisma.adDailyMetric, deps.newId, raw);
  const syncRunRepo = new PrismaAdSyncRunRepository(deps.prisma.adSyncRun, deps.newId);
  const hourlyRepo = new PrismaAdHourlyMetricRepository(deps.prisma.adHourlyMetric, deps.newId, deps.transaction);
  const countryRepo = new PrismaAdCountryMetricRepository(deps.prisma.adDailyCountryMetric, deps.newId, deps.transaction);

  // Prefetched once per composition: StartAdConnectionService/CompleteAdConnectionService/
  // RefreshConnectionTokensService all call oauthFor(platform) synchronously, so credentials
  // cannot be resolved lazily inside it.
  const apps = new Map<AdsAppPlatform, { clientId: string; clientSecret: string; developerToken?: string }>();
  for (const p of ['META', 'GOOGLE', 'TIKTOK', 'BING_ADS'] as const) {
    const app = await getAdsOAuthApp(p);
    if (app) apps.set(p, app);
  }

  const oauthFor = (platform: string) => {
    const creds = apps.get(canonicalAdsPlatform(platform)) ?? { clientId: '', clientSecret: '' };
    const p = canonicalPlatform(platform);
    if (p === 'META') return new MetaOAuthAdapter(creds);
    if (p === 'GOOGLE') return new GoogleOAuthAdapter(creds);
    if (p === 'BING') return bingHasNoOAuth();
    return new TikTokOAuthAdapter(creds);
  };

  // SyncDeps.insightsFor(platform) is a synchronous, platform-only contract (Task 7, unchanged
  // here), so it cannot receive a specific connection's reportingCurrency directly. This map is
  // primed by listConnections() below (which already reads every AdAccountConnection row) and
  // read here by externalAccountId; TikTok's adapter is the only one that needs it.
  const tiktokCurrencyByAccount = new Map<string, string | null>();

  function makeTikTokInsightsPort(): AdInsightsPort {
    const resolve = (accountId: string) => new TikTokInsightsAdapter(undefined, tiktokCurrencyByAccount.get(accountId) ?? null);
    return {
      platform: 'TIKTOK',
      fetchAccountTimezone: (input) => resolve(input.externalAccountId).fetchAccountTimezone(input),
      fetchAdInsights: async (input: AdInsightsFetchInput) => {
        const hadCachedCurrency = (tiktokCurrencyByAccount.get(input.externalAccountId) ?? null) !== null;
        const adapter = resolve(input.externalAccountId);
        const result = await adapter.fetchAdInsights(input);
        // Persist once, exactly like reportingTimezone: the next sync then never has to pay for
        // the extra fetchAdvertiserInfo request TikTokInsightsAdapter makes when currency is null.
        if (!hadCachedCurrency && adapter.resolvedCurrency) {
          tiktokCurrencyByAccount.set(input.externalAccountId, adapter.resolvedCurrency);
          await deps.prisma.adAccountConnection.updateMany({
            where: { platform: 'TIKTOK', externalAccountId: input.externalAccountId },
            data: { reportingCurrency: adapter.resolvedCurrency },
          });
        }
        return result;
      },
      fetchHourlyInsights: (input: AdInsightsFetchInput) => resolve(input.externalAccountId).fetchHourlyInsights(input),
      fetchCountryInsights: (input: AdInsightsFetchInput) => resolve(input.externalAccountId).fetchCountryInsights(input),
    };
  }

  const insightsFor = (platform: string): AdInsightsPort | null => {
    const p = canonicalAdsPlatform(platform);
    if (p === 'META') return new MetaInsightsAdapter();
    if (p === 'GOOGLE') return new GoogleAdsInsightsAdapter();
    if (p === 'TIKTOK') return makeTikTokInsightsPort();
    // Bing is token-mode conversions only: no insights adapter.
    return null;
  };

  const listConnections = async (): Promise<SyncableConnection[]> => {
    const rows = await deps.prisma.adAccountConnection.findMany({ where: { credentialKind: 'OAUTH' } });
    for (const r of rows) {
      if (r.platform === 'TIKTOK') tiktokCurrencyByAccount.set(r.externalAccountId, r.reportingCurrency ?? null);
    }
    return rows.map((r: any) => ({
      id: r.id,
      platform: r.platform,
      externalAccountId: r.externalAccountId,
      reportingTimezone: r.reportingTimezone ?? null,
      lastSyncedAt: r.lastInsightsSyncAt ?? null,
    }));
  };

  const listSpendingConnectionIds = async (since: string): Promise<string[]> => {
    const rows: Array<{ connectionId: string }> = await deps.prisma.adCreative.findMany({
      where: { metrics: { some: { date: { gte: new Date(`${since}T00:00:00.000Z`) }, spendMinor: { gt: 0 } } } },
      distinct: ['connectionId'],
      select: { connectionId: true },
    });
    return rows.map((r) => r.connectionId);
  };

  const accessTokenFor = async (connectionId: string) => {
    const connection = await connectionRepo.findById(connectionId);
    if (!connection) throw new Error(`Ad connection ${connectionId} not found`);
    const accessToken = await tokenCipher.open(connection.accessToken);
    if (connection.platform === 'GOOGLE') {
      return { accessToken, developerToken: apps.get('GOOGLE')?.developerToken };
    }
    return { accessToken };
  };

  const loadPages = (): Promise<PageRef[]> => loadAttributionPages(deps.prisma as never);

  const loadFunnels = async (): Promise<Array<{ id: string; steps: unknown }>> =>
    deps.prisma.funnel.findMany({ select: { id: true, steps: true } });

  // Built once per composition (one sync sweep) and shared by every connection in it.
  let landingFunnels: Promise<Map<string, string>> | null = null;
  const loadLandingFunnels = (): Promise<Map<string, string>> =>
    (landingFunnels ??= queryLandingFunnelsByAdId(getCurrentTenantId()));

  const saveAccountTimezone = async (connectionId: string, timezone: string): Promise<void> => {
    await deps.prisma.adAccountConnection.update({ where: { id: connectionId }, data: { reportingTimezone: timezone } });
  };

  const markSynced = async (connectionId: string, at: Date): Promise<void> => {
    await deps.prisma.adAccountConnection.update({ where: { id: connectionId }, data: { lastInsightsSyncAt: at } });
  };

  type ThumbnailUploader = (sourceUrl: string, connectionId: string) => Promise<string>;
  let thumbnailUploader: Promise<ThumbnailUploader | null> | null = null;
  const resolveThumbnailUploader = (): Promise<ThumbnailUploader | null> => {
    thumbnailUploader ??= getStorageContext().then(({ s3Config }) =>
      s3Config
        ? (sourceUrl, connectionId) =>
            uploadFromUrl(sourceUrl, `ad-creatives/${connectionId}`, s3Config, {
              allowedContentTypes: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'],
              maxBytes: 2 * 1024 * 1024,
              timeoutMs: 8000,
            })
        : null,
    );
    return thumbnailUploader;
  };

  const syncInsights = new SyncAdInsightsService({
    creativeRepo,
    metricRepo,
    hourlyRepo,
    countryRepo,
    syncRunRepo,
    insightsFor,
    listConnections,
    listSpendingConnectionIds,
    accessTokenFor,
    loadPages,
    loadFunnels,
    loadLandingFunnels,
    saveAccountTimezone,
    markSynced,
    today: todayInZone,
    uploadThumbnail: resolveThumbnailUploader,
    logger: logger.child('insights'),
  });

  const assignAdFunnel = new AssignAdFunnelService({
    creativeRepo,
    funnelExists: async (funnelId: string) => (await deps.prisma.funnel.findFirst({ where: { id: funnelId } })) != null,
  });

  const discoveryFor = (_platform: string) => ({
    discover: async () => [] as { id: string; kind: 'PIXEL' | 'CUSTOMER_LIST' | 'EVENT_SET'; externalId: string; isDefault: boolean }[],
  });

  // Queried once at authorization time, unlike insightsFor's per-sync credentials threading, so
  // platform credentials (Google's developer token, TikTok's app id/secret) are bound here from
  // the same `apps` map oauthFor already closes over, rather than passed through on every call.
  const accountDiscoveryFor = (platform: string): AdAccountDiscoveryPort => {
    const p = canonicalPlatform(platform);
    if (p === 'META') return new MetaAccountDiscoveryAdapter();
    if (p === 'GOOGLE') return new GoogleAccountDiscoveryAdapter(apps.get('GOOGLE')?.developerToken);
    if (p === 'BING') return bingHasNoOAuth();
    return new TikTokAccountDiscoveryAdapter(apps.get('TIKTOK'));
  };

  const conversionApiFor = (platform: string) => {
    const p = canonicalPlatform(platform);
    return p === 'META' ? new MetaConversionApiAdapter()
      : p === 'GOOGLE' ? new GoogleConversionApiAdapter()
      : p === 'BING' ? new BingConversionApiAdapter()
      : new TikTokConversionApiAdapter();
  };

  const recordConversion = new RecordConversionService({
    mappingRepo, attributionStore, postbackRepo,
    jobQueue: deps.jobQueue, events: deps.events, newId: deps.newId,
    funnelBindings: funnelBindingRepo, connectionRepo,
  });

  const captureAttribution = new CaptureAttributionService({ attributionStore });

  const retrySweep = new RetrySweepService({
    postbackRepo, jobQueue: deps.jobQueue, now: Date.now,
  });

  const dispatchPostback = new DispatchPostbackService({
    postbackRepo, connectionRepo,
    destinationToConnection: async (destId) => {
      const row = await deps.prisma.adConversionDestination.findFirst({ where: { id: destId } });
      return row?.connectionId ?? null;
    },
    tokenCipher,
    conversionApiFor,
    events: deps.events,
  });

  const startConnection = new StartAdConnectionService({
    oauthFor,
    encodeState: deps.encodeState,
    clientIdFor: deps.clientIdFor,
  });

  const completeConnection = new CompleteAdConnectionService({
    oauthFor,
    discoveryFor,
    accountDiscoveryFor,
    tokenCipher,
    connectionRepo,
    events: deps.events,
    decodeState: deps.decodeState,
    newId: deps.newId,
    logger: logger.child('connect'),
  });

  const createTokenConnection = new CreateTokenConnectionService({
    tokenCipher,
    connectionRepo,
    events: deps.events,
    newId: deps.newId,
  });

  const updateTokenConnection = new UpdateTokenConnectionService({
    tokenCipher,
    connectionRepo,
  });

  const configureMapping = new ConfigureEventMappingService({
    mappingRepo,
    newId: deps.newId,
  });

  const refreshTokens = new RefreshConnectionTokensService({
    oauthFor,
    tokenCipher,
    connectionRepo,
  });

  const rediscoverAccounts = new RediscoverAdAccountsService({
    accountDiscoveryFor,
    discoveryFor,
    tokenCipher,
    connectionRepo,
    newId: deps.newId,
    logger: logger.child('rediscover'),
  });

  logger.debug('acquisition-ads composition root constructed');
  return {
    recordConversion, captureAttribution, retrySweep, dispatchPostback,
    startConnection, completeConnection, createTokenConnection, updateTokenConnection, configureMapping, refreshTokens, rediscoverAccounts,
    connectionRepo, postbackRepo, mappingRepo, attributionStore, oauthFor, funnelBindingRepo,
    syncInsights, assignAdFunnel, creativeRepo,
    // Exposed alongside oauthFor (already public for the same reason): SyncAdInsightsService
    // holds these privately, but composition-root tests need to exercise the routing/decryption
    // logic directly rather than only through a full sync run.
    insightsFor, accessTokenFor, listConnections, accountDiscoveryFor,
  };
}

export async function handleAdsPostbackDispatch(payload: { postbackId: string }): Promise<{ status: string }> {
  const { createAdsDepsForRequest } = await import('./make-ads-deps');
  const ads = await makeAcquisitionAds(await createAdsDepsForRequest());
  return ads.dispatchPostback.dispatch({ postbackId: payload.postbackId });
}

registerJobHandler('ads.postback.dispatch', (payload) =>
  handleAdsPostbackDispatch(payload as { postbackId: string }),
);
