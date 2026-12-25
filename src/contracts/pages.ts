import type { CoreMemoryView, MemoryRevisionView } from './settings';

export const PAGE_NAME_MAX = 100;
export const PAGE_SLUG_MAX = 100;

// NOT in this registry: the NDJSON-streaming AI editor endpoints
// (POST /api/page/ai-chat, POST /api/page/grapes-ai-chat) and the multipart upload endpoints
// (upload-asset, upload-folder, ai-upload, import-html). defineRoute/apiCall model a single
// JSON request/response; those routes stay raw APIRoute with their request bodies typed locally.

export type PageStatusDto = 'DRAFT' | 'PUBLISHED';
export type PageEditorTypeDto = 'PUCK' | 'HTML' | 'GRAPESJS';
export type PageTypeInput = 'checkout' | 'thankyou' | 'upsell' | 'error' | 'custom';

export interface PageDomainDto {
  id: string;
  host: string;
  isPrimary: boolean;
}

export interface PageAttachedDomainDto extends PageDomainDto {
  isDefault: boolean;
}

export interface PageDomainSummaryDto extends PageDomainDto {
  pageCount: number;
}

export interface PageDomainConflictDto {
  pageId: string;
  slug: string;
  pageName: string;
  /** Set when the address is a funnel's URL rather than another page's. */
  funnelName?: string;
}

export interface PageListItemDto {
  id: string;
  name: string;
  slug: string;
  type: string;
  status: string;
  editorType: string;
  createdAt: string;
  updatedAt: string;
  domains: PageAttachedDomainDto[];
  locked: boolean;
  lockedAt: string | null;
}

export interface PageFunnelBindingDto {
  pageId: string;
  funnelId: string;
  funnelName: string;
}

export interface PageListDto {
  pages: PageListItemDto[];
  bindings: PageFunnelBindingDto[];
  total: number;
  page: number;
  perPage: number;
  totalPages: number;
}

export interface PageDetailDto {
  id: string;
  name: string;
  slug: string;
  type: string;
  status: string;
  editorType: string;
  templateName: string | null;
  draftData: unknown;
  publishedData: unknown;
  htmlContent: string | null;
  draftHtml: string | null;
  draftSettings: unknown;
  settings: unknown;
  meta: unknown;
  planContent: unknown;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  domains: PageAttachedDomainDto[];
  locked: boolean;
  lockedAt: string | null;
}

export interface CreatePageInputDto {
  name: string;
  slug: string;
  type: PageTypeInput;
  editorType?: PageEditorTypeDto;
  templateName?: string;
  /** A saved template's id; exclusive with templateName. */
  templateId?: string;
  /** Max 50. Omitted attaches the primary domain, [] attaches none. */
  domainIds?: string[];
  /** Must be one of the page's domains; omitted keeps or picks the default. */
  defaultDomainId?: string;
}

export interface CopyPageInputDto {
  sourcePageId: string;
  name?: string;
  slug?: string;
  targetPageId?: string;
}

export interface UpdatePageInputDto {
  name?: string;
  slug?: string;
  status?: PageStatusDto;
  draftData?: unknown;
  publishedData?: unknown;
  htmlContent?: string;
  draftHtml?: string;
  draftSettings?: unknown;
  settings?: unknown;
  meta?: unknown;
  planContent?: unknown;
  /** Max 50. Replaces the attached domains; [] detaches all. */
  domainIds?: string[];
  defaultDomainId?: string;
}

export interface AiModelDto {
  name: string;
  provider: string;
  isDefault: boolean;
}

export interface ChatSessionSummaryDto {
  id: string;
  title: string;
  messageCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ChatMessageDto {
  role: 'user' | 'assistant';
  text: string;
  images?: string[];
}

export interface ChatSessionDto {
  id: string;
  title: string;
  messages: ChatMessageDto[];
  createdAt: string;
  updatedAt: string;
}

export interface PageAssetDto {
  src: string;
  size: number;
  key: string;
}

export interface FunnelNextStepDto {
  nextStepUrl: string | null;
  funnelId: string | null;
  funnelName: string | null;
  currentPageType: string | null;
}

export interface PageTemplateSummaryDto {
  id: string;
  key: string;
  name: string;
  pageType: string;
  defaultSlug: string | null;
  createdAt: string;
  createdBy: string | null;
}

export interface PersonalMemoryWire {
  memory: CoreMemoryView;
  revisions: MemoryRevisionView[];
  limit: number;
}

export interface PagesContracts {
  'GET /api/page': { input: null; output: PageListDto };
  'POST /api/page': { input: CreatePageInputDto; output: PageDetailDto };
  'GET /api/page/:pageId': { input: null; output: PageDetailDto };
  'PUT /api/page/:pageId': { input: UpdatePageInputDto; output: PageDetailDto };
  'PATCH /api/page/:pageId': { input: { document: unknown; bindings?: unknown }; output: { ok: true } };
  'DELETE /api/page/:pageId': { input: null; output: { success: true } };
  'POST /api/page/:pageId/publish': { input: null; output: { ok: true } };
  'POST /api/page/:pageId/lock': { input: null; output: { lockedAt: string } };
  'POST /api/page/:pageId/unlock': { input: { code: string }; output: { ok: true } };
  'GET /api/account/totp': { input: null; output: { enrolled: boolean; enrolledAt: string | null } };
  'POST /api/account/totp': { input: { secret: string; code: string; currentCode?: string }; output: { ok: true } };
  'POST /api/account/totp/secret': { input: null; output: { secret: string; otpauthUrl: string } };
  'GET /api/account/memory': { input: null; output: PersonalMemoryWire };
  'PUT /api/account/memory': { input: { text: string } | { restore: string }; output: PersonalMemoryWire };
  'GET /api/account/notification-channel': { input: null; output: { channel: PersonalChannelView | null } };
  'PUT /api/account/notification-channel': { input: { channel: PersonalChannelInput }; output: { channel: PersonalChannelView } };
  'DELETE /api/account/notification-channel': { input: null; output: { channel: null } };
  'POST /api/account/notification-channel/test': { input: { channel?: PersonalChannelInput } | null; output: { ok: true } | { ok: false; error: string } };
  'POST /api/page/copy': { input: CopyPageInputDto; output: PageDetailDto };
  'POST /api/page/:pageId/save-as-template': { input: { name?: string } | null; output: PageTemplateSummaryDto };
  'GET /api/page-templates': { input: null; output: { templates: PageTemplateSummaryDto[]; canDelete: boolean } };
  'DELETE /api/page-templates/:templateId': { input: null; output: { success: true } };
  'GET /api/page/:pageId/funnel-next-step': { input: null; output: FunnelNextStepDto };
  'GET /api/page/domains': { input: null; output: PageDomainSummaryDto[] };
  // pageIds: max 200.
  'POST /api/page/domains/:domainId/attach': {
    input: { pageIds: string[] };
    output: { attached: string[]; conflicts: PageDomainConflictDto[] };
  };
  'POST /api/page/domains/:domainId/detach': { input: { pageIds: string[] }; output: { ok: true } };
  'GET /api/page/ai-models': { input: null; output: { models: AiModelDto[] } };
  'GET /api/page/:pageId/chat-sessions': { input: null; output: { sessions: ChatSessionSummaryDto[] } };
  'POST /api/page/:pageId/chat-sessions': {
    input: { title?: string; messages?: ChatMessageDto[] };
    output: { session: ChatSessionDto };
  };
  'GET /api/page/:pageId/chat-sessions/:sessionId': { input: null; output: { session: ChatSessionDto } };
  'PUT /api/page/:pageId/chat-sessions/:sessionId': {
    input: { title?: string; messages?: ChatMessageDto[] };
    output: { session: ChatSessionDto };
  };
  'DELETE /api/page/:pageId/chat-sessions/:sessionId': { input: null; output: { ok: true } };
  'GET /api/page/:pageId/assets': { input: null; output: { assets: PageAssetDto[] } };
  // assetId passed via ?assetId= (DELETE has no body).
  'DELETE /api/page/:pageId/assets': { input: null; output: { success: true } };
}

export type PersonalChannelInput =
  | { type: 'email'; address: string }
  | { type: 'feishu'; webhookUrl: string; secret?: string }
  | { type: 'slack'; webhookUrl: string };
// Hook addresses come back as their last characters only.
export type PersonalChannelView =
  | { type: 'email'; address: string }
  | { type: 'feishu'; webhookUrl: string; hasSecret: boolean }
  | { type: 'slack'; webhookUrl: string };
