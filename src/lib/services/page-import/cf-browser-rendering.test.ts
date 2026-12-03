import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  config: {} as Record<string, unknown>,
  env: {} as Record<string, string>,
}));

vi.mock('@/lib/config/get-config', () => ({
  getConfig: async (key: string, fallback?: unknown) => h.config[key] ?? fallback,
  setConfig: async () => {},
  deleteConfig: async () => {},
}));
vi.mock('@/lib/runtime/env', async (orig) => ({
  ...(await orig<typeof import('@/lib/runtime/env')>()),
  readEnv: (key: string) => h.env[key],
}));

import type { SafeFetchOptions } from '@/lib/utils/safe-url';
import { fetchRenderedContent, getBrowserRenderingCredentials } from './cf-browser-rendering';
import { BrowserRenderingHttpError } from './errors';

const credentials = { accountId: 'acc123', apiToken: 'tok-secret' };
type Call = { url: string; opts: SafeFetchOptions };

function fakeFetch(responses: Array<() => Response>, calls: Call[]) {
  return async (url: string, opts: SafeFetchOptions) => {
    calls.push({ url, opts });
    const next = responses.shift();
    if (!next) throw new Error(`unexpected fetch ${url}`);
    return next();
  };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => () =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

beforeEach(() => {
  h.config = {};
  h.env = {};
});

describe('getBrowserRenderingCredentials', () => {
  it('prefers the stored Integrations key, then the env fallback, else null', async () => {
    expect(await getBrowserRenderingCredentials()).toBeNull();

    h.env = { CF_BROWSER_RENDERING_ACCOUNT_ID: 'env-acc', CF_BROWSER_RENDERING_API_TOKEN: 'env-tok' };
    expect(await getBrowserRenderingCredentials()).toEqual({ accountId: 'env-acc', apiToken: 'env-tok' });

    h.config = { 'cf.browser_rendering.account_id': 'stored-acc', 'cf.browser_rendering.api_token': 'stored-tok' };
    expect(await getBrowserRenderingCredentials()).toEqual({ accountId: 'stored-acc', apiToken: 'stored-tok' });
  });

  it('is null when only one half is set', async () => {
    h.config = { 'cf.browser_rendering.account_id': 'stored-acc' };
    expect(await getBrowserRenderingCredentials()).toBeNull();
  });
});

describe('fetchRenderedContent', () => {
  it('posts the body to the content endpoint with the bearer token', async () => {
    const calls: Call[] = [];
    const out = await fetchRenderedContent({
      credentials,
      body: { url: 'https://shop.example/' },
      cacheTTL: 0,
      timeoutMs: 20_000,
      maxBytes: 2 * 1024 * 1024,
      fetch: fakeFetch([json({ success: true, result: '<html></html>', meta: { status: 200 } })], calls),
    });

    expect(out).toEqual({ html: '<html></html>', meta: { status: 200 } });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.cloudflare.com/client/v4/accounts/acc123/browser-rendering/content?cacheTTL=0');
    expect(calls[0].opts).toMatchObject({ method: 'POST', schemes: ['https:'], timeoutMs: 20_000, maxBytes: 2 * 1024 * 1024 });
    const headers = new Headers(calls[0].opts.headers);
    expect(headers.get('authorization')).toBe('Bearer tok-secret');
    expect(headers.get('content-type')).toBe('application/json');
    expect(JSON.parse(calls[0].opts.body as string)).toEqual({ url: 'https://shop.example/' });
  });

  it('returns an empty meta when the response has none', async () => {
    const out = await fetchRenderedContent({
      credentials,
      body: {},
      timeoutMs: 1000,
      fetch: fakeFetch([json({ success: true, result: '<p>x</p>' })], []),
    });
    expect(out).toEqual({ html: '<p>x</p>', meta: {} });
  });

  it('retries once on browser-run after a 404', async () => {
    const calls: Call[] = [];
    const out = await fetchRenderedContent({
      credentials,
      body: {},
      cacheTTL: 0,
      timeoutMs: 1000,
      fetch: fakeFetch([json({ success: false, errors: [{ code: 7000, message: 'No route' }] }, 404), json({ success: true, result: 'ok' })], calls),
    });
    expect(out.html).toBe('ok');
    expect(calls.map((c) => c.url)).toEqual([
      'https://api.cloudflare.com/client/v4/accounts/acc123/browser-rendering/content?cacheTTL=0',
      'https://api.cloudflare.com/client/v4/accounts/acc123/browser-run/content?cacheTTL=0',
    ]);

    const twice: Call[] = [];
    await expect(
      fetchRenderedContent({ credentials, body: {}, timeoutMs: 1000, fetch: fakeFetch([json({}, 404), json({}, 404), json({}, 404)], twice) }),
    ).rejects.toMatchObject({ status: 404 });
    expect(twice).toHaveLength(2);
  });

  it('turns errors into BrowserRenderingHttpError with the status, messages and Retry-After', async () => {
    const failed = fetchRenderedContent({
      credentials,
      body: {},
      timeoutMs: 1000,
      fetch: fakeFetch([json({ success: false, errors: [{ code: 1, message: 'Navigation timeout' }] })], []),
    });
    await expect(failed).rejects.toBeInstanceOf(BrowserRenderingHttpError);
    await expect(failed).rejects.toMatchObject({ status: 200, body: 'Navigation timeout' });

    await expect(
      fetchRenderedContent({ credentials, body: {}, timeoutMs: 1000, fetch: fakeFetch([json({ success: false, errors: [] }, 429, { 'retry-after': '30' })], []) }),
    ).rejects.toMatchObject({ status: 429, retryAfter: 30 });

    await expect(
      fetchRenderedContent({ credentials, body: {}, timeoutMs: 1000, fetch: fakeFetch([() => new Response('denied', { status: 401 })], []) }),
    ).rejects.toMatchObject({ status: 401, body: 'denied' });
  });
});
