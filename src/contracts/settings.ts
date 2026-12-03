import type { LlmModel, LlmModelType } from '@/lib/config/llm-models-types';
import type { RecallStatsRange } from '@/lib/services/recall-stats.service';
import type { AdsAppPlatform } from '@/lib/config/ads-apps';
import type { PluginSettingsField, PluginSettingsValues } from '@/lib/plugins/types';
import type { AuditLogPage } from '@/lib/audit/read';
import type { NoteScope, NoteView } from '@/lib/agent/memory/notes';
import type { SuggestionView } from '@/lib/agent/memory/suggestions';

// apiKey is masked; never plaintext over the wire.
export type LlmModelMasked = LlmModel;

export interface LlmModelInput {
  type: LlmModelType;
  provider: string;
  name: string;
  modelId: string;
  baseUrl: string;
  /** Empty string keeps the existing stored key. */
  apiKey: string;
  options?: Record<string, unknown>;
  isDefault?: boolean;
}

export interface LlmTestInput extends LlmModelInput {}

export interface LlmTestResult {
  ok: boolean;
  error?: string;
}

export interface RecallInterval {
  hours: number;
  emailTemplateType: string;
  couponId?: string | null;
}

export interface RecallConfigWire {
  id: string | null;
  isEnabled: boolean;
  intervals: RecallInterval[];
  isGlobalDefault?: boolean;
}

export interface RecallPutInput {
  isEnabled: boolean;
  intervals: RecallInterval[];
}

export interface RecallPutResult {
  id: string | null;
  isEnabled: boolean;
  intervals: RecallInterval[];
}

export interface RecallStatsWire {
  range: RecallStatsRange;
  emailsSent: number;
  ordersRecovered: number;
  recoveryRate: number | null;
}

export interface LocalizationWire {
  timezone: string;
}

export interface LocalizationPutInput {
  timezone: string;
}

export interface CurrencySettingsWire {
  reportingCurrency: string;
  mode: 'auto' | 'manual';
  manualRates: Record<string, number>;
}

export interface CurrencyRateRowWire {
  currency: string;
  rate: number | null;
  date: string | null;
}

export interface CurrencyWire {
  settings: CurrencySettingsWire;
  rows: CurrencyRateRowWire[];
}

export interface GoogleMapsWire {
  apiKeyMasked: string;
  hasConfig: boolean;
  serviceAccountEmail: string;
}

export interface GoogleMapsPutInput {
  apiKey?: string | null;
  serviceAccount?: string | null;
}

export interface PluginJobRow {
  id: string;
  status: string;
  attemptCount: number;
  maxAttempts: number;
  label: string | null;
  failureReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PluginSettingsWire {
  panel: { id: string; title: string; description?: string; fields: PluginSettingsField[] };
  values: PluginSettingsValues;
  hasConfig: boolean;
  jobs: PluginJobRow[];
}

export interface PluginSettingsPutInput {
  values: PluginSettingsValues;
}

export interface BrowserRenderingWire {
  accountId: string;
  apiTokenMasked: string;
  hasToken: boolean;
}

export interface BrowserRenderingPutInput {
  accountId?: string | null;
  apiToken?: string | null;
}

export interface BrowserRenderingTestInput {
  accountId?: string;
  apiToken?: string;
}

export interface BrowserRenderingTestResult {
  ok: boolean;
  htmlSize?: number;
  error?: string;
}

export interface MaintenancePatchInput {
  enabled?: boolean;
  message?: string | null;
  password?: string;
  clearPassword?: boolean;
}

export interface MaintenancePatchResult {
  enabled: boolean;
  message: string;
  hasPassword: boolean;
  canEdit: boolean;
}

export interface AiConversionAnalysisLastResult {
  runAt: string;
  timeRange: string;
  sessionsAnalyzed: number;
  summary: string;
  analysis: string;
  hasLlmInsights: boolean;
}

export interface AiConversionAnalysisWire {
  prompt: string;
  frequencyMinutes: number;
  lastResult: AiConversionAnalysisLastResult | null;
}

export interface AiConversionAnalysisPutInput {
  prompt?: string | null;
  frequencyMinutes?: number;
}

export type MaskedChannel =
  | { type: 'email'; recipients: string[] }
  | { type: 'slack'; webhookUrl: string; webhookUrlHasStored: boolean }
  | { type: 'webhook'; url: string; urlHasStored: boolean; secret: string; secretHasStored: boolean };

export interface MaskedPairingWire {
  id: string;
  name: string;
  enabled: boolean;
  events: string[];
  channel: MaskedChannel;
}

export interface NotificationPairingInput {
  id?: string;
  name?: string;
  enabled?: boolean;
  events?: string[];
  channel: unknown;
}

export interface NotificationsWire {
  pairings: MaskedPairingWire[];
}

export interface NotificationsPutInput {
  pairings: NotificationPairingInput[];
}

export interface NotificationTestInput {
  pairing: NotificationPairingInput;
}

export interface NotificationTestResult {
  ok: boolean;
  error?: string;
}

export interface NotificationLogWire {
  id: string;
  channel: string;
  purpose: string;
  recipient: string;
  subject: string | null;
  content: string;
  status: string;
  error: string | null;
  createdAt: string;
}

export interface NotificationLogsWire {
  items: NotificationLogWire[];
  total: number;
  page: number;
  pageSize: number;
}

export interface StorageConfigWire {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  keyPrefix: string;
  staticDomain?: string | null;
  test?: { uploadedKey: string; fetched: boolean; url: string | null };
}

export interface StoragePutInput {
  endpoint?: string;
  region?: string;
  bucket?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  keyPrefix?: string;
  staticDomain?: string | null;
}

export interface StorageStatusWire {
  configured: boolean;
}

export interface PaymentAccountDto {
  id: string;
  provider: string;
  name: string;
  settings: Record<string, unknown>;
  isActive: boolean;
  boundDomains: { id: string; host: string }[];
  // Secret values come back as '****'; sending '****' or '' keeps the stored value.
  credentials: Record<string, string>;
}

export interface PaymentAccountCreateInput {
  provider: string;
  name: string;
  credentials?: Record<string, string>;
  settings?: Record<string, unknown>;
  isActive?: boolean;
}

export interface PaymentAccountPatchInput {
  name?: string;
  credentials?: Record<string, string>;
  settings?: Record<string, unknown>;
  isActive?: boolean;
}

export type EcommerceProvider = 'SHOPIFY' | 'WOOCOMMERCE' | 'PICOCART';
export type FulfillmentMode = 'merged' | 'split';

export interface EcommerceConfigWire {
  provider: EcommerceProvider;
  isActive: boolean;
  fulfillmentMode: FulfillmentMode;
  maskedCredentials: Record<string, unknown>;
}

export interface EcommercePutInput {
  provider: EcommerceProvider;
  credentials: Record<string, unknown>;
  isActive?: boolean;
  fulfillmentMode?: FulfillmentMode;
}

export interface EmailTemplateUpsertInput {
  templateType: string;
  name: string;
  subject: string;
  content: string;
  design?: unknown;
  isActive?: boolean;
  language?: string;
}

export interface AdsAppConnectionWire {
  id: string;
  externalAccountId: string;
  displayName: string | null;
  status: string;
  reportingTimezone: string | null;
  credentialKind: 'OAUTH' | 'TOKEN';
}

export interface AdsAppPlatformWire {
  platform: AdsAppPlatform;
  label: string;
  hasConfig: boolean;
  clientIdMasked: string;
  hasDeveloperToken: boolean;
  relayEnabled: boolean;
  connections: AdsAppConnectionWire[];
}

export interface AdsAppsWire {
  platforms: AdsAppPlatformWire[];
}

export interface AdsAppsPutInput {
  platform: AdsAppPlatform;
  /** Empty string or null clears the stored client id. */
  clientId?: string | null;
  /** Empty string keeps the existing secret; null clears it. */
  clientSecret?: string | null;
  /** Google only. Empty string keeps the existing token; null clears it (falls back to the built-in token). */
  developerToken?: string | null;
}

export interface EmailTemplateUpsertResult {
  ok: true;
  templateType: string;
  versionId: string;
}

export interface AgentAccessSettings {
  mcpEnabled: boolean;
  restEnabled: boolean;
  instructions: string;
  toolNotes: Record<string, string>;
}

export interface AgentToolInfo {
  group: string;
  name: string;
  title: string;
  description: string;
}

// Result of the last tool call test of this exact model configuration; null when never tested.
export type AgentToolCheckState = 'passed' | 'failed' | null;

export interface AgentUsageTotals {
  turns: number;
  tokensIn: number;
  tokensOut: number;
}

export interface AgentSettingsWire {
  model: string | null;
  effective: { name: string; source: 'tenant' | 'platform' | 'default'; protocol: 'anthropic' | 'openai-compatible' | 'workers-ai'; toolCalling: boolean } | null;
  textModels: Array<{ name: string; provider: string; toolCheck: AgentToolCheckState }>;
  usage: { today: AgentUsageTotals; month: AgentUsageTotals };
  // Set only while the platform model is in use and the platform caps daily tokens.
  allowance: { dailyTokens: number; usedToday: number } | null;
  // Which backend render_page uses: the Workers BROWSER binding, the Integrations Browser Rendering key, or none.
  renderBackend: 'binding' | 'api' | null;
}

export interface AgentAccessWire extends AgentAccessSettings {
  tools: AgentToolInfo[];
}

export interface CoreMemoryView {
  text: string;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface MemoryRevisionView {
  id: string;
  target: string;
  before: string | null;
  after: string | null;
  authorId: string | null;
  authorName?: string | null;
  authorKind: 'person' | 'assistant';
  reason: string | null;
  conversationId: string | null;
  createdAt: string;
}

export interface SettingsContracts {
  'GET /api/audit-log': { input: null; output: AuditLogPage };

  'GET /api/settings/agent': { input: null; output: AgentSettingsWire };
  'PUT /api/settings/agent': { input: { model: string | null }; output: AgentSettingsWire };
  'POST /api/settings/agent/probe-secret': { input: null; output: { rotatedAt: string } };

  'GET /api/settings/agent-memory/core': { input: null; output: { memory: CoreMemoryView; limit: number } };
  'PUT /api/settings/agent-memory/core': { input: { text: string }; output: { memory: CoreMemoryView; limit: number } };
  'GET /api/settings/agent-memory/revisions': { input: null; output: { revisions: MemoryRevisionView[] } };
  'POST /api/settings/agent-memory/revisions/:id/restore': { input: null; output: { ok: true } };
  'GET /api/settings/agent-memory/notes': { input: null; output: { notes: NoteView[]; nextCursor: string | null } };
  'POST /api/settings/agent-memory/notes': { input: { title: string; summary: string; body: string; scope: NoteScope }; output: { note: NoteView } };
  'GET /api/settings/agent-memory/notes/:id': { input: null; output: { note: NoteView } };
  'PUT /api/settings/agent-memory/notes/:id': { input: { title?: string; summary?: string; body?: string; archived?: false }; output: { note: NoteView } };
  'DELETE /api/settings/agent-memory/notes/:id': { input: null; output: { note: NoteView } };
  'GET /api/settings/agent-memory/guides': { input: null; output: { guides: Array<{ key: string; title: string; summary: string; body: string }> } };
  'GET /api/settings/agent-memory/suggestions': { input: null; output: { suggestions: Array<SuggestionView & { authorName: string | null }> } };
  'POST /api/settings/agent-memory/suggestions/:id': { input: { decision: 'accept' | 'dismiss' }; output: { suggestion: SuggestionView } };

  'GET /api/settings/agent-access': { input: null; output: AgentAccessWire };
  'PUT /api/settings/agent-access': { input: AgentAccessSettings; output: AgentAccessWire };

  'GET /api/settings/llm': { input: null; output: { models: LlmModelMasked[] } };
  'POST /api/settings/llm': { input: LlmModelInput; output: { models: LlmModelMasked[] } };
  // type + name supplied via ?type=&name= query params (apiCall omits DELETE bodies).
  'DELETE /api/settings/llm': { input: null; output: { models: LlmModelMasked[] } };
  'POST /api/settings/llm/test': { input: LlmTestInput; output: LlmTestResult };

  'GET /api/settings/recall': { input: null; output: RecallConfigWire };
  'PUT /api/settings/recall': { input: RecallPutInput; output: RecallPutResult };
  'GET /api/settings/recall/stats': { input: null; output: RecallStatsWire };

  'GET /api/settings/localization': { input: null; output: LocalizationWire };
  'PUT /api/settings/localization': { input: LocalizationPutInput; output: LocalizationWire };

  'GET /api/analytics/currency': { input: null; output: CurrencyWire };
  'PUT /api/analytics/currency': { input: { settings: CurrencySettingsWire }; output: CurrencyWire };

  'GET /api/settings/google-maps': { input: null; output: GoogleMapsWire };
  'PUT /api/settings/google-maps': { input: GoogleMapsPutInput; output: GoogleMapsWire };

  'GET /api/settings/browser-rendering': { input: null; output: BrowserRenderingWire };
  'PUT /api/settings/browser-rendering': { input: BrowserRenderingPutInput; output: BrowserRenderingWire };
  'POST /api/settings/browser-rendering/test': {
    input: BrowserRenderingTestInput;
    output: BrowserRenderingTestResult;
  };

  'GET /api/settings/ads': { input: null; output: AdsAppsWire };
  'PUT /api/settings/ads': { input: AdsAppsPutInput; output: AdsAppsWire };

  'PATCH /api/settings/domains/:id/maintenance': { input: MaintenancePatchInput; output: MaintenancePatchResult };

  'GET /api/settings/ai-conversion-analysis': { input: null; output: AiConversionAnalysisWire };
  'PUT /api/settings/ai-conversion-analysis': {
    input: AiConversionAnalysisPutInput;
    output: { ok: true };
  };
  'DELETE /api/settings/ai-conversion-analysis': { input: null; output: { success: true } };

  'GET /api/settings/plugins/:panelId': { input: null; output: PluginSettingsWire };
  'PUT /api/settings/plugins/:panelId': { input: PluginSettingsPutInput; output: PluginSettingsWire };
  'DELETE /api/settings/plugins/:panelId': { input: null; output: PluginSettingsWire };

  'GET /api/settings/notifications': { input: null; output: NotificationsWire };
  'PUT /api/settings/notifications': { input: NotificationsPutInput; output: NotificationsWire };
  'POST /api/settings/notifications/test': { input: NotificationTestInput; output: NotificationTestResult };
  'GET /api/settings/notifications/logs': { input: null; output: NotificationLogsWire };

  'GET /api/settings/storage': { input: null; output: StorageConfigWire | null };
  'PUT /api/settings/storage': { input: StoragePutInput; output: StorageConfigWire };
  'DELETE /api/settings/storage': { input: null; output: { success: true } };
  'GET /api/settings/storage/status': { input: null; output: StorageStatusWire };

  'GET /api/settings/payment/accounts': { input: null; output: PaymentAccountDto[] };
  'POST /api/settings/payment/accounts': { input: PaymentAccountCreateInput; output: PaymentAccountDto };
  'GET /api/settings/payment/accounts/:id': { input: null; output: PaymentAccountDto };
  'PATCH /api/settings/payment/accounts/:id': { input: PaymentAccountPatchInput; output: PaymentAccountDto };
  'DELETE /api/settings/payment/accounts/:id': { input: null; output: null };

  'GET /api/ecommerce/config': { input: null; output: EcommerceConfigWire | null };
  'PUT /api/ecommerce/config': { input: EcommercePutInput; output: EcommerceConfigWire };
  'DELETE /api/ecommerce/config': { input: null; output: { success: true } };
  'POST /api/ecommerce/resync': { input: null; output: { synced: number } };

  'POST /api/settings/email-templates': {
    input: EmailTemplateUpsertInput;
    output: EmailTemplateUpsertResult;
  };
}
