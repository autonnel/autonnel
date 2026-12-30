import type { AdAccountConnection, ConversionDestination } from '../../domain/connection/ad-account-connection';
import type { Postback } from '../../domain/postback/postback';
import type { EventMappingProfile } from '../../domain/mapping/event-mapping-profile';
import type { AttributionTouch } from '../../domain/value-objects/attribution-touch';
import type { SealedToken } from '../../domain/value-objects/sealed-token';
import type { PlatformRef, PlatformCapability } from '../../domain/value-objects/platform-ref';
import type { NeutralPayload } from '../../domain/services/payload-assembler';
import type { ConversionEvent } from '../../domain/value-objects/conversion-event';
import type { MatchState } from '../../domain/services/url-attribution';

export interface OAuthTokenGrant {
  accessToken: string;
  refreshToken: string;
  expiresInSec: number;
  grantedScopes: string[];
  // Account ids the platform reported as authorized alongside the token (TikTok's advertiser_ids).
  accountIds?: string[];
}

export interface PlatformOAuthPort {
  capability(): PlatformCapability;
  buildAuthorizeUrl(input: { state: string; redirectUri: string; clientId: string }): string;
  exchangeCode(input: { code: string; redirectUri: string }): Promise<OAuthTokenGrant>;
  refresh(input: { refreshToken: string }): Promise<OAuthTokenGrant>;
}

export interface PlatformConversionApiPort {
  platform: PlatformRef;
  sendConversion(input: {
    accessToken: string;
    destination: ConversionDestination;
    event: ConversionEvent;
    payload: NeutralPayload;
    testEventCode?: string;
  }): Promise<{ acknowledged: boolean; providerRef?: string; eventsReceived?: number; error?: string; retryable?: boolean }>;
}

export interface DestinationDiscoveryPort {
  discover(input: { accessToken: string; externalAccountId: string }): Promise<ConversionDestination[]>;
}

export interface DiscoveredAdAccount {
  externalAccountId: string;
  name: string | null;
  currency: string | null;
  timezone: string | null;
}

// Queried once at authorization time (see CompleteAdConnectionService), not per sync like
// AdInsightsPort, so implementations bind platform credentials (developer token, app id/secret)
// via their constructor rather than through this method's input.
export interface AdAccountDiscoveryPort {
  platform: string;
  listAccounts(input: {
    accessToken: string;
    developerToken?: string;
    loginCustomerId?: string;
    accountIds?: string[];
  }): Promise<DiscoveredAdAccount[]>;
}

export interface ConnectionRepositoryPort {
  findById(id: string): Promise<AdAccountConnection | null>;
  findByPlatformAccount(platform: PlatformRef, externalAccountId: string): Promise<AdAccountConnection | null>;
  list(): Promise<AdAccountConnection[]>;
  save(connection: AdAccountConnection): Promise<void>;
  // Reporting metadata (currency/timezone) lives only on the row, not the domain entity, and a
  // missing value here must leave the existing column untouched rather than clobber it with null
  // -- not every platform's account list returns it, and a later sync fills it in lazily.
  saveDiscoveredMeta(input: {
    platform: PlatformRef;
    externalAccountId: string;
    currency: string | null;
    timezone: string | null;
  }): Promise<void>;
}

export interface PostbackRepositoryPort {
  findByDedup(destinationId: string, eventId: string): Promise<Postback | null>;
  findById(id: string): Promise<Postback | null>;
  claimDuePending(limit: number, nowMs: number): Promise<Postback[]>;
  save(postback: Postback): Promise<void>;
}

export interface EventMappingRepositoryPort {
  findActive(): Promise<EventMappingProfile | null>;
  save(profile: EventMappingProfile): Promise<void>;
}

export interface AttributionStorePort {
  put(input: { key: string; touch: AttributionTouch; ttlSec: number }): Promise<void>;
  get(key: string): Promise<AttributionTouch | null>;
}

export interface TokenCipherPort {
  seal(plaintext: string, tokenVersion: number): Promise<SealedToken>;
  open(token: SealedToken): Promise<string>;
}

// Re-exported platform ports (do not redefine; import the real types in composition).
export type { JobEnqueuePort } from '../../../shared-kernel/event-envelope';
export type { DomainEventPublisherPort } from '../../../shared-kernel/event-envelope';

export interface TenantConfigPort {
  get(key: string, envFallback?: string): Promise<string | null>;
}

export type CreativeFormat = 'video' | 'image' | 'carousel' | 'dynamic' | 'other';

export interface CreativeContent {
  creativeExternalId: string | null;
  format: CreativeFormat | null;
  headline: string | null;
  body: string | null;
  thumbnailSourceUrl: string | null;
}

export interface CreativeUpsert {
  externalAdId: string;
  name: string;
  status: string;
  campaignExternalId: string | null;
  campaignName: string | null;
  adsetExternalId: string | null;
  adsetName: string | null;
  destinationUrl: string | null;
  normalizedPath: string | null;
  autoFunnelId: string | null;
  matchState: MatchState;
  lastSeenAt: Date;
  // undefined leaves the stored content columns untouched.
  creative?: CreativeContent | null;
  // Empty keeps the stored pixel.
  conversionPixelId?: string | null;
}

export interface CreativeRow extends Omit<CreativeUpsert, 'creative'>, CreativeContent {
  thumbnailKey: string | null;
  thumbnailForCreativeId: string | null;
  id: string;
  connectionId: string;
  platform: string;
  manualFunnelId: string | null;
}

export interface ThumbnailCandidate {
  id: string;
  connectionId: string;
  externalAdId: string;
  creativeExternalId: string;
  thumbnailSourceUrl: string;
}

export interface AdPixelLookupPort {
  pixelForAd(externalAdId: string): Promise<string | null>;
}

export interface AdCreativeRepositoryPort extends AdPixelLookupPort {
  // Returns externalAdId -> creative id so the caller can write metrics in the same pass.
  upsertMany(connectionId: string, platform: string, rows: CreativeUpsert[]): Promise<Map<string, string>>;
  listByConnection(connectionId: string): Promise<CreativeRow[]>;
  findById(creativeId: string): Promise<CreativeRow | null>;
  setManualFunnel(creativeId: string, funnelId: string | null): Promise<void>;
  setAutoFunnel(creativeId: string, funnelId: string): Promise<void>;
  listThumbnailCandidates(args: { creativeIds: string[] }): Promise<ThumbnailCandidate[]>;
  saveThumbnail(id: string, key: string, forCreativeId: string): Promise<void>;
}

export interface DailyMetricUpsert {
  creativeId: string;
  date: string; // YYYY-MM-DD in the ad account timezone
  currency: string;
  spendMinor: number;
  impressions: number;
  clicks: number;
  linkClicks: number | null;
  conversions: number;
  // Null when the platform reports no checkout-start metric at all.
  initiateCheckout: number | null;
  conversionValueMinor: number | null;
}

export interface AdDailyMetricRepositoryPort {
  upsertMany(rows: DailyMetricUpsert[]): Promise<number>;
}

export interface HourlyMetricInsert {
  creativeId: string;
  hourStart: Date;
  currency: string;
  spendMinor: number;
  impressions: number;
  clicks: number;
  linkClicks: number | null;
}

export interface CountryMetricInsert {
  creativeId: string;
  date: string; // YYYY-MM-DD in the ad account timezone
  country: string;
  currency: string;
  spendMinor: number;
  impressions: number;
  clicks: number;
  linkClicks: number | null;
}

export interface AdHourlyMetricRepositoryPort {
  // Deletes the connection's rows in [from, to) (UTC) and inserts `rows`; returns the inserted count.
  replaceWindow(input: { connectionId: string; from: Date; to: Date; rows: HourlyMetricInsert[] }): Promise<number>;
}

export interface AdCountryMetricRepositoryPort {
  // Account days, inclusive on both ends.
  replaceWindow(input: { connectionId: string; start: string; end: string; rows: CountryMetricInsert[] }): Promise<number>;
}

export interface AdSyncRunRepositoryPort {
  start(input: { connectionId: string; windowStart: string; windowEnd: string }): Promise<string>;
  finish(input: {
    runId: string;
    status: 'OK' | 'FAILED';
    adsFetched: number;
    daysUpserted: number;
    truncated: boolean;
    error?: string;
    breakdownError?: string;
  }): Promise<void>;
}

export interface AdInsightRow {
  externalAdId: string;
  name: string;
  status: string;
  campaignExternalId: string | null;
  campaignName: string | null;
  adsetExternalId: string | null;
  adsetName: string | null;
  destinationUrl: string | null;
  creative?: CreativeContent | null;
  conversionPixelId?: string | null;
  // YYYY-MM-DD in the ad account's own reporting timezone. Never converted.
  date: string;
  currency: string;
  spendMinor: number;
  impressions: number;
  clicks: number;
  linkClicks: number | null;
  conversions: number;
  initiateCheckout: number | null;
  conversionValueMinor: number | null;
}

export interface AdHourlyInsightRow {
  externalAdId: string;
  // YYYY-MM-DD and hour 0-23 in the ad account's reporting timezone.
  date: string;
  hour: number;
  currency: string;
  spendMinor: number;
  impressions: number;
  clicks: number;
  linkClicks: number | null;
}

export interface AdCountryInsightRow {
  externalAdId: string;
  date: string;
  // ISO 3166-1 alpha-2 upper case; ZZ when the platform reports unknown.
  country: string;
  currency: string;
  spendMinor: number;
  impressions: number;
  clicks: number;
  linkClicks: number | null;
}

export interface AdInsightsFetchInput {
  accessToken: string;
  externalAccountId: string;
  start: string; // YYYY-MM-DD, account timezone
  end: string; // YYYY-MM-DD, account timezone, inclusive
  developerToken?: string;
  loginCustomerId?: string;
}

export interface AdInsightsPort {
  platform: string;
  fetchAdInsights(input: AdInsightsFetchInput): Promise<{ rows: AdInsightRow[]; truncated: boolean }>;
  fetchHourlyInsights?(input: AdInsightsFetchInput): Promise<{ rows: AdHourlyInsightRow[]; truncated: boolean }>;
  fetchCountryInsights?(input: AdInsightsFetchInput): Promise<{ rows: AdCountryInsightRow[]; truncated: boolean }>;
  fetchAccountTimezone(input: { accessToken: string; externalAccountId: string; developerToken?: string }): Promise<string | null>;
}
