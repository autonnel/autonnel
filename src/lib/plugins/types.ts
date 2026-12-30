


import type { Attributes, PluginTagType, TagEntity, TagKeyInfo } from '@/lib/tags/filter';
import type { User } from '@prisma/client';
import type { ZodType } from 'zod';
import type { ActionPreview } from '@/lib/agent/types';
import type { Hooks } from '@/lib/hooks/hooks';
import type { TenantContext } from '@/lib/tenant/types';
import type { PaymentProviderRegistration } from '@/lib/adapters/payment/registry';
import type { PaymentProviderPort } from '@/modules/payments/application/ports/outbound';
import type { PluginFeatureDef } from '@/modules/shared-kernel/plugin-features';

export type { PluginFeatureDef };

export type {
  PaymentProviderPort, PaymentRequestContext, ProviderCreateIntentInput, ProviderCreateIntentResult,
  ProviderOffSessionChargeInput, ProviderCaptureResult, ProviderConfirmResult, ProviderRefundResult,
  ParsedWebhook, IntentAmountHint, WebhookAck,
} from '@/modules/payments/application/ports/outbound';
export type { PaymentProviderRegistration, PaymentFormFieldSpec } from '@/lib/adapters/payment/registry';

// Keyed by the provider slug, which must equal `registration.dbProvider` (e.g. 'ACME').
export interface PluginPaymentProvider {
  registration: PaymentProviderRegistration;
  writableAccountFields?: readonly string[];
  create(config: Record<string, string>, runtime: PluginRuntime): PaymentProviderPort;
}
export type PaymentProviderFactory = PluginPaymentProvider;


export interface AuthProvider {
  name: string;

  verifySession(request: Request): Promise<User | null>;

  renderLoginExtras?: () => Promise<string | undefined> | string | undefined;
}

export type EmailProviderFactory = (...args: unknown[]) => unknown;
export type EcommerceProviderFactory = (...args: unknown[]) => unknown;
export type AdsProviderFactory = (...args: unknown[]) => unknown;

export interface PluginRoute {
  pattern: string;
  entrypoint: string;
  // Reachable on storefront hosts without the storefront rewrite; the static part before the first `[` becomes a public prefix.
  public?: boolean;
}

export interface ConfigKeyDef {
  key: string;
  envFallback: string;
}

export type AutonnelHooks = Partial<Hooks>;


export interface Banner {
  id: string;
  message: string;
  kind?: 'info' | 'warning' | 'error';
  actionLabel?: string;
  actionHref?: string;
}


export type VisibleFunnels = { all: true } | { all: false; funnelIds: string[] };

// Omitted fields mean unlimited tokens, 50 watches and a 5 minute minimum interval.
export interface AgentBudget {
  // tokensIn + tokensOut per site-timezone day, counted only while the platform model is in use.
  dailyTokens?: number;
  watchLimit?: number;
  minWatchIntervalMinutes?: number;
}

export interface PolicyHooks {
  canEditMaintenance?: (ctx: TenantContext) => boolean | Promise<boolean>;
  maxCustomDomains?: (ctx: TenantContext) => number | Promise<number>;



  bypassStorefrontDomainCheck?: (request: Request) => boolean | Promise<boolean>;


  storageBannerEnabled?: () => boolean | Promise<boolean>;
  getGlobalBanners?: (ctx: TenantContext) => Promise<Banner[]> | Banner[];
  // Shown in the page editor right after a successful publish (e.g. the storefront is not public yet).
  publishNotice?: (ctx: TenantContext) => Promise<Banner | null> | Banner | null;
  visibleFunnels?: (ctx: TenantContext, user: { id: string }) => VisibleFunnels | Promise<VisibleFunnels>;
  agentModel?: (ctx: TenantContext) => Promise<string | null> | string | null;
  agentBudget?: (ctx: TenantContext) => Promise<AgentBudget> | AgentBudget;
}


export interface ComponentRef {
  entrypoint: string;
}


export interface MenuItem {
  id: string;
  label: string;
  href: string;
  icon?: string;
  // Feature id (core or plugin-registered) the viewer must hold for the item to show; omitted means always visible.
  feature?: string;
}


export interface UiSlots {
  'settings.storage.replace'?: ComponentRef;
  'settings.menu.append'?: MenuItem[];
  'sidebar.system.append'?: MenuItem[];
  // Top-level entries in the Manage section, after the core workspace items.
  'sidebar.workspace.append'?: MenuItem[];
  // Items in the Analytics sidebar submenu, before Currency. The page at each href passes activeNav="analytics.<id>".
  'analytics.tabs.append'?: MenuItem[];
  // Tabs inside every funnel, before Custom Code. `[funnelId]` in href is replaced; the page at it renders FunnelTabs itself.
  'funnel.tabs.append'?: MenuItem[];
  'settings.domains.afterForm'?: ComponentRef;
  'maintenance.toggle.tooltip'?: ComponentRef;
  'topbar.org.name'?: ComponentRef;
  'nav.hidden'?: string[];
}

export type SingleValueSlotId =
  | 'settings.storage.replace'
  | 'settings.domains.afterForm'
  | 'maintenance.toggle.tooltip'
  | 'topbar.org.name';

export type ListSlotId =
  | 'settings.menu.append'
  | 'sidebar.system.append'
  | 'sidebar.workspace.append'
  | 'analytics.tabs.append'
  | 'funnel.tabs.append'
  | 'nav.hidden';


export interface AdsPlatformField {
  key: string;
  label: string;
  placeholder?: string;
}

export interface AdsPlatformMeta {
  id: 'FACEBOOK' | 'TIKTOK' | 'GOOGLE_ADS' | 'BING_ADS' | string;
  label: string;

  mode: 'token' | 'oauth';
  fields?: AdsPlatformField[];
  oauthAuthorizeUrl?: string;
}

export interface PluginPuckComponent {
  config: import('@puckeditor/core').Config['components'][string];
  category?: string;
  load?: () => Promise<import('react').ComponentType<any>>;
  schema?: { allowedZones: string[]; requiredProps: string[] };
  fullWidth?: boolean;
}

export interface PluginTemplate {
  value: string;
  label: string;
  subtitle?: string;
  section: 'funnel' | 'store' | 'utility';
  defaultPageType: 'CUSTOM' | 'CHECKOUT' | 'UPSELL' | 'THANKYOU' | 'ERROR';
  defaultSlug?: string;
  thumbnail?: string;
  data?: import('@puckeditor/core').Data;
  generator?: () => import('@puckeditor/core').Data;
  requires?: string[];
}

// The bundle-bound members (component render/load, template data/generator/thumbnail)
// reach the app bundle via the virtual module re-export of `builderEntry`, never
// through the plugin object.
export interface BuilderExtension {
  name?: string;
  puckComponents?: Record<string, PluginPuckComponent>;
  templates?: PluginTemplate[];
}

export interface PluginConversion {
  kind: 'purchase' | 'upsell';
  // Stable per conversion across event redelivery: the saleRef, or `${saleRef}-upsell-${n}`.
  conversionId: string;
  saleRef: string;
  amountMinor: number;
  currencyCode: string;
  funnelId?: string;
  // The buyer's tracked page URLs (with query), newest first, deduplicated.
  visitedUrls: string[];
  occurredAt: string;
}

export interface PluginFetchInit {
  method?: 'GET' | 'POST' | 'PUT';
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
}

export interface PluginLogger {
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

// Core capabilities handed to plugin callbacks so plugins never import core runtime modules.
// Eventually consistent (Workers KV in production), no atomic operations, read errors return null.
// Only for data that may be lost and rebuilt.
export interface PluginCache {
  get<T>(key: string): Promise<T | null>;
  set<T>(key: string, value: T, ttlSeconds?: number): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface PluginPageRef {
  id: string;
  name: string;
  slug: string;
  type: string;
  status: string;
}

export interface PluginExternalConversionInput {
  source: string;
  externalId: string;
  eventId: string;
  visitorId: string;
  funnelId: string;
  pageId: string;
  amountMinor: number;
  currencyCode: string;
  occurredAt: string;
  status: 'approved' | 'pending' | 'rejected';
  sendToAds: boolean;
}

export interface PluginExternalConversionResult {
  created: boolean;
  enqueuedPostbacks: number;
  adsSkipReason:
    | 'no-funnel' | 'unbound-funnel' | 'no-mapping' | 'no-ad' | 'no-ad-pixel' | 'pixel-not-connected' | 'disabled' | null;
}

export interface PluginRuntime {
  // Pages of the current tenant, most recently updated first.
  listPages(): Promise<PluginPageRef[]>;
  getConfig<T = unknown>(key: string): Promise<T | undefined>;
  // Durable, deduplicated by idempotencyKey, retried with backoff by the core job poll.
  enqueueJob(kind: string, idempotencyKey: string, payload: unknown): Promise<void>;
  // SSRF-guarded outbound fetch.
  fetch(url: string, init?: PluginFetchInit): Promise<Response>;
  // Prisma delegate for one of this plugin's own schemaExtension models, scoped to the current tenant.
  model(name: string): PluginModelDelegate;
  // Scoped to this plugin and the current tenant.
  cache: PluginCache;
  // Active accounts of a payment provider registered by this plugin: account-level settings plus decrypted credentials, without per-domain binding fields.
  paymentAccounts(slug: string): Promise<Array<{ id: string; config: Record<string, string> }>>;
  replacePaymentAccountField(slug: string, accountId: string, field: string, expected: string, value: string): Promise<'updated' | 'unchanged' | 'not_found' | 'conflict'>;
  // Read-only, tenant-scoped views of core data.
  read: PluginReadPort;
  // Text models configured in Settings -> LLM.
  llm: PluginLlmPort;
  // Idempotent per (source, externalId): sends to the funnel's bound ad accounts once when approved; repeats only update status, amount and currency.
  recordExternalConversion(input: PluginExternalConversionInput): Promise<PluginExternalConversionResult>;
  // Kind must be `outbound_click` or start with `plugin:<pluginName>:`.
  recordActivityEvent(event: PluginActivityEventInput): Promise<void>;
  // Writes `plugin.<pluginName>.<event>` to the audit log with the current actor; throws for an event
  // missing from the plugin's auditActions. Secret-looking fields in changes are redacted.
  recordAudit(entry: PluginAuditEntry): void;
  // Tags on objects of the plugin's own `taggables` types; any other type throws.
  tags: PluginTagsPort;
  // Starts a background re-pull of the ad accounts that spent in the last days. One start per
  // tenant per two minutes; 'busy' when a sync is already running.
  refreshAdSpend(): Promise<PluginAdSpendRefresh>;
  logger: PluginLogger;
}

export interface PluginTagsPort {
  // One entry per id; key names follow Settings > Tags.
  attributes(type: PluginTagType, ids: string[]): Promise<Map<string, Attributes>>;
  // Replaces only the keys sent, [] clears one, and returns the result. A broken rule (unknown key, value not
  // listed, ...) throws an error named TagValidationError; check the name, not the class.
  // label: the object's name for the audit log, saves a call to `labels`.
  set(type: PluginTagType, id: string, patch: Attributes, label?: string): Promise<Attributes>;
}

export type PluginAdSpendRefresh =
  | { started: true }
  | { started: false; reason: 'cooldown' | 'busy'; retryAfterSeconds: number };

export interface PluginAuditChange {
  field: string;
  before: string | number | boolean | null;
  after: string | number | boolean | null;
}

export interface PluginAuditEntry {
  event: string;
  entityType: string;
  entityId?: string;
  entityLabel?: string;
  summary: string;
  changes?: PluginAuditChange[];
}

// feature guards who may subscribe watches to the action; label names it in the audit log filters.
export interface PluginAuditActionDef {
  feature: string;
  label: string;
}

export interface PluginActivityEventInput {
  visitorId: string;
  funnelId: string | null;
  pageId: string | null;
  kind: string;
  url: string | null;
  occurredAt: string;
}

// `at` is the row's createdAt, or updatedAt for orders.
export interface ReadCursor { at: string; id: string }

export interface PluginReadActivityEvent {
  id: string;
  visitorId: string;
  sessionId: string | null;
  funnelId: string | null;
  pageId: string | null;
  stepId: string | null;
  kind: string;
  url: string | null;
  country: string | null;
  // Autonomous system number of the visitor's IP; null before 1.13.0 and off Workers.
  asn: number | null;
  // payment_button_click only: method key (paypal_express, stripe, ...); null for other kinds.
  paymentMethod: string | null;
  // add_to_cart only: true when the buyer picked the product, not an automatic preselection.
  buyerPicked: boolean;
  occurredAt: string;
  createdAt: string;
}

export interface PluginReadOrder {
  id: string;
  saleRef: string;
  status: string;
  capturedTotal: number;
  currencyCode: string;
  createdAt: string;
  updatedAt: string;
  visitorId: string | null;
  funnelId: string | null;
  lines: unknown;
  refunds: unknown;
}

// One row per checkout attempt (payment intent), from its checkout snapshot.
export interface PluginReadPaymentIntent {
  id: string;
  saleRef: string;
  visitorId: string | null;
  funnelId: string | null;
  host: string | null;
  // Lower-cased provider slug, e.g. paypal, stripe, cod.
  provider: string;
  // PayPal button that started the sale (express, form, card); null otherwise and before 1.14.0.
  paymentFlow: string | null;
  status: string;
  capturedAt: string | null;
  // Buyer address country as entered (ISO-2 when the form sends it); null when unknown.
  country: string | null;
  // 1-based upsell steps whose lines were added to this sale.
  upsellSteps: number[];
  createdAt: string;
  updatedAt: string;
}

export interface PluginReadExternalConversion {
  id: string;
  source: string;
  externalId: string;
  eventId: string;
  visitorId: string;
  funnelId: string;
  pageId: string;
  amountMinor: number;
  currencyCode: string;
  occurredAt: string;
  status: string;
  adsSkipReason: string | null;
  adsSentAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PluginReadAdMetric {
  connectionId: string;
  platform: string;
  accountId: string;
  accountName: string | null;
  accountTimezone: string | null;
  currency: string;
  date: string;
  campaignId: string | null;
  campaignName: string | null;
  adsetId: string | null;
  adsetName: string | null;
  adId: string;
  adName: string;
  funnelId: string | null;
  spendMinor: number;
  impressions: number;
  clicks: number;
  linkClicks: number | null;
  // Timezone `date` is a day in: the requested tz when re-cut from hourly rows, else accountTimezone.
  dayZone: string | null;
}

export interface PluginReadAdHourOfDayMetric extends Omit<PluginReadAdMetric, 'date' | 'dayZone'> {
  hour: number;
}

export interface PluginReadAdCountryMetric extends PluginReadAdMetric {
  country: string;
}

export interface PluginReadAdCreative {
  platform: string;
  // externalAdId
  adId: string;
  format: string | null;
  headline: string | null;
  body: string | null;
  thumbnailUrl: string | null;
}

export interface PluginReadAdFallbackAccount {
  accountName: string | null;
  accountTimezone: string | null;
}

// Timestamp ranges are [from, to); adMetrics dates are YYYY-MM-DD, both ends inclusive.
// Cursor reads only return rows whose cursor timestamp is older than READ_SETTLE_LAG_MS, so rows
// committed late are not skipped; consumers should still re-read an overlap window behind the cursor.
export interface PluginReadBuyerOrder { saleRef: string; status: string; capturedTotal: number; currencyCode: string; createdAt: string; paymentProvider: string | null; host: string | null; funnelId: string | null }
export interface PluginReadBuyerIntent { saleRef: string; provider: string; amountMinor: number; currencyCode: string; createdAt: string; host: string | null; funnelId: string | null }

// accessToken is valid for at least validForSeconds; null with `error` when PayPal refused the account.
export interface PluginReadPaypalToken { accountId: string; name: string; mode: 'live' | 'sandbox'; accessToken: string | null; validForSeconds: number; error: string | null }

export interface PluginReadPort {
  // An omitted or empty `kinds` means no kind filter.
  activityEvents(args: { after?: ReadCursor; limit: number; kinds?: string[] }): Promise<{ rows: PluginReadActivityEvent[]; next: ReadCursor | null }>;
  // Paged by (updatedAt, id), so status changes and refunds come back; the cursor's `at` holds updatedAt.
  orders(args: { after?: ReadCursor; limit: number }): Promise<{ rows: PluginReadOrder[]; next: ReadCursor | null }>;
  // At most 1000 visitor ids per call; more throws.
  ordersByVisitors(visitorIds: string[]): Promise<PluginReadOrder[]>;
  // Paged by (updatedAt, id); the cursor's `at` holds updatedAt.
  paymentIntents(args: { after?: ReadCursor; limit: number }): Promise<{ rows: PluginReadPaymentIntent[]; next: ReadCursor | null }>;
  // At most 1000 visitor ids per call; more throws.
  paymentIntentsByVisitors(visitorIds: string[]): Promise<PluginReadPaymentIntent[]>;
  // Paged by (updatedAt, id); the cursor's `at` holds updatedAt. An omitted `source` means all sources.
  externalConversions(args: { after?: ReadCursor; limit: number; source?: string }): Promise<{ rows: PluginReadExternalConversion[]; next: ReadCursor | null }>;
  // At most 1000 visitor ids per call; more throws.
  externalConversionsByVisitors(visitorIds: string[]): Promise<PluginReadExternalConversion[]>;
  // At most 1000 event ids per call; more throws. lastError comes from the latest attempt.
  postbacksByEventIds(eventIds: string[]): Promise<Array<{ eventId: string; destinationId: string; status: string; attemptCount: number; lastError: string | null }>>;
  // Click ids stored for the visitor's ad touch; null when absent. fbclid is the raw parameter value.
  attributionClickIds(visitorId: string): Promise<{ fbclid: string | null; gclid: string | null; ttclid: string | null }>;
  // At most 50000 rows each; `truncated` is true when more matched. With `tz` (IANA, unknown zones throw),
  // connections whose hourly rows cover every account day with spend are re-cut into days in `tz`;
  // the others keep account days and are listed in `fallbackAccounts`. Without `tz` it is always empty.
  adMetrics(args: { from: string; to: string; tz?: string }): Promise<{ rows: PluginReadAdMetric[]; truncated: boolean; fallbackAccounts: PluginReadAdFallbackAccount[] }>;
  // Covered connections only, summed per ad per hour of day in `tz` over the range.
  adMetricsByHour(args: { from: string; to: string; tz: string }): Promise<{ rows: PluginReadAdHourOfDayMetric[]; truncated: boolean; fallbackAccounts: PluginReadAdFallbackAccount[] }>;
  // Account days, like adMetrics without `tz`.
  adCountryMetrics(args: { from: string; to: string }): Promise<{ rows: PluginReadAdCountryMetric[]; truncated: boolean }>;
  // At most 1000 ad ids per call; more throws. When an ad id exists in several connections the most recently seen one wins.
  // thumbnailUrl is the stored copy when site storage is configured, else the platform's own URL, else null.
  adCreatives(args: { adIds: string[] }): Promise<PluginReadAdCreative[]>;
  // lastRunAt: start of the latest account sync, failed ones included. syncing: a sync started in
  // the last 15 minutes has not finished.
  adSyncStatus(): Promise<{ oauthConnections: number; lastSyncAt: string | null; lastRunAt: string | null; syncing: boolean }>;
  // firstPageId is the first page in workflow order (landing before checkout), not steps[0].
  // url is the funnel's own address (path without a leading slash); null means its first page's address is used.
  // attributes maps tag key names to values; tags is the default key's values.
  funnels(): Promise<Array<{ id: string; name: string; tags: string[]; attributes: Attributes; steps: Array<{ pageId: string; stepSlug: string }>; firstPageId: string | null; url: { host: string; path: string } | null }>>;
  // In display order. Names can change, ids do not.
  tagKeys(entity: TagEntity): Promise<TagKeyInfo[]>;
  catalogProducts(): Promise<Array<{ productId: string; title: string; variantIds: string[] }>>;
  // At most 5000 visitor ids (more throws) and 50000 rows; `truncated` is true when more matched.
  pageEngagement(args: { pageId: string; from: string; to: string; visitorIds?: string[] }): Promise<{ rows: Array<{ visitorId: string; maxScrollPct: number | null; viewportPct: number | null; activeMs: number | null }>; truncated: boolean }>;
  pageContent(pageId: string): Promise<{ published: unknown | null; draftDiffers: boolean } | null>;
  paymentErrors(args: { funnelId: string; from: string; to: string; limit: number }): Promise<Array<{ occurredAt: string; provider: string | null; message: string | null }>>;
  convertMinor(amountMinor: number, from: string, to: string, date: string): Promise<number | null>;
  // Funnels the user may see; { all: true } unless a plugin restricts it.
  visibleFunnels(userId: string): Promise<VisibleFunnels>;
  // Short code set for the user under Settings > Users; null when unset.
  userCode(userId: string): Promise<string | null>;
  // Everyone with a membership, suspended ones included.
  members(): Promise<Array<{ id: string; name: string | null; code: string | null }>>;
  // Newest first, at most 500, every status. Matches the lowercased email or attribution.visitorId; both null returns [].
  ordersByBuyer(args: { email: string | null; visitorId: string | null; since: string }): Promise<PluginReadBuyerOrder[]>;
  // PROCESSING or AUTHORIZED intents whose saleRef has no order yet, newest first, at most 100.
  pendingIntentsByBuyer(args: { email: string | null; visitorId: string | null; since: string }): Promise<PluginReadBuyerIntent[]>;
  paymentMethods(): Promise<Array<{ provider: string; displayName: string }>>;
  domains(): Promise<Array<{ id: string; host: string }>>;
  // Access tokens of the active core PAYPAL accounts, from the checkout's token cache. Never the client secret.
  paypalAccessTokens(): Promise<PluginReadPaypalToken[]>;
  reportingCurrency(): Promise<string>;
  siteTimezone(): Promise<string>;
}

export interface PluginLlmPort {
  textModels(): Promise<Array<{ name: string; isDefault: boolean }>>;
  // Throws LlmNotConfiguredError when no text model matches.
  resolve(name?: string): Promise<{ model: import('ai').LanguageModel; modelId: string }>;
}

export interface PluginModelDelegate {
  findMany(args?: any): Promise<any[]>;
  findFirst(args?: any): Promise<any | null>;
  findUnique(args: any): Promise<any | null>;
  count(args?: any): Promise<number>;
  create(args: any): Promise<any>;
  createMany(args: any): Promise<{ count: number }>;
  update(args: any): Promise<any>;
  updateMany(args: any): Promise<{ count: number }>;
  upsert(args: any): Promise<any>;
  delete(args: any): Promise<any>;
  deleteMany(args?: any): Promise<{ count: number }>;
}

export interface PluginCron {
  // Must start with `plugin.`; also names the sweep's lock and last-run marker.
  name: string;
  // The worker ticks every 5 minutes, so that is the effective floor.
  intervalMs: number;
  // Defaults to the interval.
  lockTtlSeconds?: number;
  run: (runtime: PluginRuntime) => Promise<void>;
}

// Throwing marks the attempt failed and schedules a retry.
export type PluginJobHandler = (payload: unknown, runtime: PluginRuntime) => Promise<unknown>;

export interface PluginSettingsField {
  key: string;
  label: string;
  type: 'text' | 'url' | 'toggle';
  placeholder?: string;
  help?: string;
  required?: boolean;
  defaultValue?: string | boolean;
}

export type PluginSettingsValues = Record<string, string | boolean>;

export interface PluginSettingsPanel {
  // URL slug: /settings/plugins/<id>
  id: string;
  title: string;
  description?: string;
  // One AppConfig key holding every field as a JSON object.
  configKey: string;
  fields: PluginSettingsField[];
  // Returns an error message, or null when the values are acceptable.
  validate?: (values: PluginSettingsValues) => string | null;
  // Recent jobs of these kinds are listed on the panel page as a delivery log.
  jobKinds?: string[];
}

export interface CheckoutGuardInput {
  email: string | null;
  visitorId: string | null;
  provider: string;
  host: string | null;
  funnelId: string | null;
  amountMinor: number;
  currencyCode: string;
  stage: 'submit' | 'approve';
  excludeSaleRef: string | null;
}

export type CheckoutGuardResult =
  | { allow: true }
  | { allow: false; code: string; message?: string; previousSaleRef?: string };

export type CheckoutGuard = (
  input: CheckoutGuardInput,
  runtime: PluginRuntime,
) => Promise<CheckoutGuardResult | null | undefined>;

export interface StorefrontGuardInput {
  request: Request;
  url: URL;
  host: string;
  // Customer-facing path, without any internal rewrite prefix.
  path: string;
  pageId: string;
  pageSlug: string;
  // `entryOf`: funnels whose first page is this one, oldest first. `id`: the one this request
  // certainly belongs to; null when the page starts none, or several and the URL does not say which.
  funnel: { id: string | null; entryOf: string[] };
  // Visitor tracking id (anid), possibly just minted for this request.
  trackingId: string;
  // The operator looking at their own page (check=1, draft=true or a depth deep link).
  isPreview: boolean;
  // Cloudflare request properties (asn, country, ...) of the original request; null off Workers.
  cf: Record<string, unknown> | null;
  // An operator's signed probe asking what one side sees: 'blocked' is the side the guard keeps
  // real visitors away from. Guards should answer for that side without recording it as traffic.
  probe?: { side: 'visitor' | 'blocked' } | null;
}

// `page` renders another published page of this tenant in place of the requested one.
// `redirect` and `html` answer the request directly; the guard is responsible for any logging.
export type StorefrontGuardResult =
  | { kind: 'page'; pageId: string }
  | { kind: 'redirect'; url: string; status?: 301 | 302 | 303 | 307 | 308 }
  | { kind: 'html'; html: string };

// Runs on every storefront page request after the page resolves and before anything is recorded
// or rendered. Returning null or undefined, or throwing, lets the request through unchanged.
export type StorefrontGuard = (
  input: StorefrontGuardInput,
  runtime: PluginRuntime,
) => Promise<StorefrontGuardResult | null | undefined>;

export interface OrderFact {
  label: string;
  value: string;
  href?: string;
}

export interface PluginAgentTool {
  name: string;
  title: string;
  description: string;
  requiredFeature: string;
  inputSchema: ZodType;
  respectsFunnelVisibility?: boolean;
  writeAccess?: boolean;
  // Also offers the tool to API keys: over MCP, and in GET /api/v1.1/tools under this address, which one of the
  // plugin's routes must serve (`:id` for `[id]`). Without it only the admin assistant has the tool.
  rest?: { method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; path: string };
  // Throw an error named PluginToolError to show its message to the caller; any other error stays in the log.
  handler(input: any, ctx: { runtime: PluginRuntime; userId: string }): Promise<unknown>;
  preview?(input: any, ctx: { runtime: PluginRuntime; userId: string }): Promise<ActionPreview>;
}

export interface PluginAgentGuide {
  key: string;
  title: string;
  summary: string;
  body: string;
}

// Objects of the plugin that take the tags defined under Settings > Tags. `type` is stored with every tag:
// keep it once released. Ids are the plugin's own, unique within a tenant.
export interface PluginTaggable {
  type: PluginTagType;
  label: string;
  // Lower case, as in "still used on 3 conversions".
  plural: string;
  // Display names for the audit log and conflict messages; ids left out show as they are.
  labels(runtime: PluginRuntime, ids: string[]): Promise<Map<string, string>>;
}

export interface AutonnelPlugin {
  name: string;
  version: string;
  // Permissions the plugin gates its own routes on. They appear under Settings → Permissions next to the
  // core features, only the admin role has them by default, and userHasFeature / apiGuard accept the ids.
  features?: PluginFeatureDef[];
  onConversion?: (conversion: PluginConversion, runtime: PluginRuntime) => Promise<void>;
  // Kinds must start with `plugin.` so they cannot shadow core job kinds.
  jobHandlers?: Record<string, PluginJobHandler>;
  crons?: PluginCron[];
  storefrontGuard?: StorefrontGuard;
  checkoutGuard?: CheckoutGuard;
  orderFacts?: (runtime: PluginRuntime, order: { saleRef: string; paymentProvider: string | null }) => Promise<OrderFact[]>;
  settingsPanels?: PluginSettingsPanel[];
  // In the assistant, tools with writeAccess run only after the user confirms a card.
  agentTools?: PluginAgentTool[];
  taggables?: PluginTaggable[];
  // Read-only guides for the admin assistant, listed as guide:<plugin>/<key>.
  agentGuides?: PluginAgentGuide[];
  authProvider?: AuthProvider;
  hooks?: AutonnelHooks;
  policyHooks?: PolicyHooks;
  uiSlots?: UiSlots;
  paymentProviders?: Record<string, PaymentProviderFactory>;
  emailProviders?: Record<string, EmailProviderFactory>;
  ecommerceProviders?: Record<string, EcommerceProviderFactory>;
  adsProviders?: Record<string, AdsProviderFactory>;
  adsPlatforms?: AdsPlatformMeta[];

  puckComponents?: Record<string, PluginPuckComponent>;
  templates?: PluginTemplate[];
  // Import specifier of the './builder' subpath module supplying the bundle-bound members.
  builderEntry?: string;
  engines?: { autonnel?: string };

  // Prisma DSL with new model / enum blocks only. Every model needs `tenantId String` and may not
  // reference core models. Composed into the deployment schema by `autonnel schema:compose`.
  schemaExtension?: string;
  routes?: PluginRoute[];
  // Absolute directories holding the plugin's UI sources, so Tailwind generates the classes they use.
  tailwindSources?: string[];
  configKeys?: ConfigKeyDef[];
  // Events this plugin records through runtime.recordAudit, keyed by event name (lower.dotted).
  auditActions?: Record<string, PluginAuditActionDef>;
}
