
import { createLogger } from '@/lib/logger';
import { getCfBrowserRenderingAccountId, getCfBrowserRenderingApiToken } from '@/lib/config/keys';
import { assertSafeUrl, safeFetch, type SafeFetchOptions } from '@/lib/utils/safe-url';
import { BrowserRenderingHttpError, BrowserRenderingNotConfiguredError } from './errors';

const logger = createLogger('CfBrowserRendering');

const DEFAULT_TIMEOUT_MS = 60_000;
const GOTO_TIMEOUT_MS = 30_000;
const ACTION_TIMEOUT_MS = 3_000;

interface CfContentResponse {
  success?: boolean;
  result?: unknown;
  errors?: Array<{ code?: number; message?: string }>;
  meta?: RenderedContentMeta;
}

export interface BrowserRenderingCredentials {
  accountId: string;
  apiToken: string;
}

export interface RenderedContentMeta {
  finalUrl?: string;
  status?: number;
  title?: string;
}

export type BrowserRenderingFetch = (url: string, opts: SafeFetchOptions) => Promise<Response>;

// The stored Integrations key wins over the CF_BROWSER_RENDERING_* env fallback (readConfigKey).
export async function getBrowserRenderingCredentials(): Promise<BrowserRenderingCredentials | null> {
  const [accountId, apiToken] = await Promise.all([getCfBrowserRenderingAccountId(), getCfBrowserRenderingApiToken()]);
  const id = typeof accountId === 'string' ? accountId.trim() : '';
  const token = typeof apiToken === 'string' ? apiToken.trim() : '';
  return id && token ? { accountId: id, apiToken: token } : null;
}

function retryAfterSeconds(res: Response): number | null {
  const n = Number(res.headers.get('retry-after'));
  return Number.isFinite(n) && n > 0 ? n : null;
}

function errorText(text: string): string {
  try {
    const parsed = JSON.parse(text) as CfContentResponse;
    const messages = parsed.errors?.map((e) => e.message).filter(Boolean).join('; ');
    if (messages) return messages;
  } catch {
    // Not JSON: the raw body is the message.
  }
  return text;
}

// Some Cloudflare docs name the product Browser Run; the API answers 404 on the path it does not serve.
const CONTENT_PATHS = ['browser-rendering', 'browser-run'] as const;

export async function fetchRenderedContent(input: {
  credentials: BrowserRenderingCredentials;
  body: Record<string, unknown>;
  cacheTTL?: number;
  timeoutMs: number;
  maxBytes?: number;
  fetch?: BrowserRenderingFetch;
}): Promise<{ html: string; meta: RenderedContentMeta }> {
  const doFetch = input.fetch ?? safeFetch;
  const query = input.cacheTTL === undefined ? '' : `?cacheTTL=${input.cacheTTL}`;
  let res: Response | null = null;
  for (const path of CONTENT_PATHS) {
    res = await doFetch(`https://api.cloudflare.com/client/v4/accounts/${input.credentials.accountId}/${path}/content${query}`, {
      method: 'POST',
      schemes: ['https:'],
      followRedirects: false,
      timeoutMs: input.timeoutMs,
      ...(input.maxBytes ? { maxBytes: input.maxBytes } : {}),
      headers: { Authorization: `Bearer ${input.credentials.apiToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(input.body),
    });
    if (res.status !== 404) break;
    res.body?.cancel().catch(() => {});
  }
  const response = res!;
  const text = response.status === 404 ? '' : await response.text();
  if (!response.ok) {
    logger.warn('Browser Rendering non-2xx', { status: response.status, body: text.slice(0, 200) });
    throw new BrowserRenderingHttpError(response.status, errorText(text), retryAfterSeconds(response));
  }

  let payload: CfContentResponse;
  try {
    payload = JSON.parse(text) as CfContentResponse;
  } catch {
    throw new BrowserRenderingHttpError(response.status, `Non-JSON response: ${text.slice(0, 200)}`);
  }
  if (!payload.success || typeof payload.result !== 'string') {
    const msg = payload.errors?.map((e) => e.message).filter(Boolean).join('; ') || 'unknown error';
    throw new BrowserRenderingHttpError(response.status, msg);
  }
  return { html: payload.result, meta: payload.meta && typeof payload.meta === 'object' ? payload.meta : {} };
}

export async function fetchRenderedHtml(
  url: string,
  opts?: { timeoutMs?: number; accountId?: string; apiToken?: string },
): Promise<string> {
  await assertSafeUrl(url, { schemes: ['http:', 'https:'] });

  const stored = opts?.accountId && opts?.apiToken ? null : await getBrowserRenderingCredentials();
  const accountId = opts?.accountId || stored?.accountId;
  const apiToken = opts?.apiToken || stored?.apiToken;
  if (!accountId || !apiToken) throw new BrowserRenderingNotConfiguredError();

  const { html } = await fetchRenderedContent({
    credentials: { accountId, apiToken },
    timeoutMs: opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    body: {
      url,
      gotoOptions: { waitUntil: 'load', timeout: GOTO_TIMEOUT_MS },
      actionTimeout: ACTION_TIMEOUT_MS,
      viewport: { width: 1280, height: 800 },
    },
  });
  return html;
}

export async function isBrowserRenderingConfigured(): Promise<boolean> {
  return (await getBrowserRenderingCredentials()) !== null;
}

export async function fetchScreenshot(
  url: string,
  opts?: { timeoutMs?: number; accountId?: string; apiToken?: string; fullPage?: boolean },
): Promise<{ base64: string; contentType: string }> {
  await assertSafeUrl(url, { schemes: ['http:', 'https:'] });

  let accountId = opts?.accountId;
  let apiToken = opts?.apiToken;
  if (!accountId) accountId = await getCfBrowserRenderingAccountId();
  if (!apiToken) apiToken = await getCfBrowserRenderingApiToken();
  if (!accountId || !apiToken) throw new BrowserRenderingNotConfiguredError();

  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${accountId}/browser-rendering/screenshot`;
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        url,
        gotoOptions: { waitUntil: 'load', timeout: GOTO_TIMEOUT_MS },
        viewport: { width: 1280, height: 800 },
        screenshotOptions: { type: 'png', fullPage: opts?.fullPage ?? false },
      }),
      signal: controller.signal,
    });

    // The /screenshot endpoint returns raw PNG bytes on success, not JSON.
    if (!res.ok) {
      const body = await res.text();
      logger.warn('Browser Rendering screenshot non-2xx', { status: res.status, body: body.slice(0, 200) });
      throw new BrowserRenderingHttpError(res.status, body);
    }

    const buffer = await res.arrayBuffer();
    const base64 = Buffer.from(buffer).toString('base64');
    const contentType = res.headers.get('content-type') || 'image/png';
    return { base64, contentType };
  } finally {
    clearTimeout(timer);
  }
}
