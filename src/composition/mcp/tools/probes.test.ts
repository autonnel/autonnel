import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  bindings: {} as Record<string, unknown>,
  domains: [
    { tenantId: 't1', host: 'shop.example' },
    { tenantId: 't2', host: 'other-tenant.example' },
  ],
  fetched: [] as string[],
  credentials: null as null | { accountId: string; apiToken: string },
}));

vi.mock('@/lib/db', () => ({
  getBasePrisma: () => ({
    domain: {
      findMany: async ({ where }: { where: { tenantId: string } }) => h.domains.filter((d) => d.tenantId === where.tenantId),
    },
  }),
}));
vi.mock('@/lib/agent/probe/secret', () => ({ getProbeSecret: async () => 'e'.repeat(64) }));
vi.mock('@/lib/utils/safe-url', async (orig) => ({
  ...(await orig<typeof import('@/lib/utils/safe-url')>()),
  safeFetch: async (url: string) => {
    h.fetched.push(url);
    return new Response('ok', { status: 200 });
  },
}));

vi.mock('@/lib/services/page-import/cf-browser-rendering', async (orig) => ({
  ...(await orig<typeof import('@/lib/services/page-import/cf-browser-rendering')>()),
  getBrowserRenderingCredentials: async () => h.credentials,
}));

vi.mock('@/lib/runtime/env', async (orig) => ({
  ...(await orig<typeof import('@/lib/runtime/env')>()),
  getBinding: (key: string) => h.bindings[key],
}));

import { PROBE_HEADER, verifyProbe } from '@/lib/agent/probe/signature';
import { runWithContext } from '@/lib/tenant/context';
import type { SafeFetchOptions } from '@/lib/utils/safe-url';
import { BACKTEST_TOOLS } from '@/lib/agent/watches/backtest';
import { McpRequestError } from '../tool-errors';
import {
  probeTools,
  probeUrl,
  renderPage,
  type ProbeDeps,
  type RenderBrowserLike,
  type RenderDeps,
} from './probes';

const secret = 'd'.repeat(64);
const tenant = new Set(['shop.example', 'go.shop.example']);

type Call = { url: string; opts: SafeFetchOptions };

function deps(routes: Record<string, () => Response>, calls: Call[]): ProbeDeps {
  return {
    fetch: async (url, opts) => {
      calls.push({ url, opts });
      const route = routes[url];
      if (!route) throw new Error(`unexpected fetch ${url}`);
      return route();
    },
    hostMatcher: async () => (host) => tenant.has(host),
    secret: async () => secret,
    now: () => 0,
  };
}

const redirect = (location: string, status = 301) => () => new Response(null, { status, headers: { location } });
const page = (body = '<h1>Welcome</h1>', status = 200) => () => new Response(body, { status, headers: { 'content-type': 'text/html' } });

function header(call: Call): string | null {
  return new Headers(call.opts.headers).get(PROBE_HEADER);
}

afterEach(() => {
  h.bindings = {};
  h.credentials = null;
});

describe('probeUrl', () => {
  it('rejects a host outside the tenant before any fetch', async () => {
    const calls: Call[] = [];
    await expect(probeUrl({ url: 'https://evil.example/' }, deps({}, calls))).rejects.toThrow(McpRequestError);
    await expect(probeUrl({ url: 'ftp://shop.example/' }, deps({}, calls))).rejects.toThrow(McpRequestError);
    expect(calls).toEqual([]);
  });

  it('signs every tenant hop for its own host and path and never follows redirects inside safeFetch', async () => {
    const calls: Call[] = [];
    const result = await probeUrl(
      { url: 'http://shop.example/a?x=1', as: 'blocked' },
      deps(
        {
          'http://shop.example/a?x=1': redirect('https://shop.example/b'),
          'https://shop.example/b': redirect('https://go.shop.example/c/d', 302),
          'https://go.shop.example/c/d': page(),
        },
        calls,
      ),
    );

    expect(calls.map((c) => c.url)).toEqual(['http://shop.example/a?x=1', 'https://shop.example/b', 'https://go.shop.example/c/d']);
    const expected = [
      { host: 'shop.example', path: '/a' },
      { host: 'shop.example', path: '/b' },
      { host: 'go.shop.example', path: '/c/d' },
    ];
    for (const [i, call] of calls.entries()) {
      expect(call.opts.followRedirects).toBe(false);
      expect(call.opts.timeoutMs).toBe(10_000);
      expect(await verifyProbe({ header: header(call), secret, ...expected[i] })).toEqual({ side: 'blocked' });
      const other = expected[(i + 1) % expected.length];
      expect(await verifyProbe({ header: header(call), secret, ...other })).toBeNull();
    }
    expect(result.hops).toEqual([
      { url: 'http://shop.example/a?x=1', status: 301, location: 'https://shop.example/b', ms: 0, external: false },
      { url: 'https://shop.example/b', status: 302, location: 'https://go.shop.example/c/d', ms: 0, external: false },
      { url: 'https://go.shop.example/c/d', status: 200, location: null, ms: 0, external: false },
    ]);
    expect(result.final).toEqual({ url: 'https://go.shop.example/c/d', status: 200, host: 'go.shop.example', contains: null });
    expect(result.checks).toBeNull();
    expect(result.note).toBeNull();
    expect(result.status).toBe(200);
    expect(result.failedChecks).toBe(0);
  });

  it('defaults to the visitor side', async () => {
    const calls: Call[] = [];
    await probeUrl({ url: 'https://shop.example/' }, deps({ 'https://shop.example/': page() }, calls));
    expect(await verifyProbe({ header: header(calls[0]), secret, host: 'shop.example', path: '/' })).toEqual({ side: 'visitor' });
  });

  it('fetches the first external hop once without the probe header and stops there', async () => {
    const calls: Call[] = [];
    const result = await probeUrl(
      { url: 'https://shop.example/out', expect: { host: 'offer.example', status: 302 } },
      deps(
        {
          'https://shop.example/out': redirect('/go'),
          'https://shop.example/go': redirect('https://offer.example/land', 302),
          'https://offer.example/land': redirect('https://offer.example/next', 302),
        },
        calls,
      ),
    );

    expect(calls.map((c) => c.url)).toEqual(['https://shop.example/out', 'https://shop.example/go', 'https://offer.example/land']);
    expect(header(calls[2])).toBeNull();
    expect(calls[2].opts.followRedirects).toBe(false);
    expect(result.hops[2]).toEqual({ url: 'https://offer.example/land', status: 302, location: 'https://offer.example/next', ms: 0, external: true });
    expect(result.final).toEqual({ url: 'https://offer.example/land', status: 302, host: 'offer.example', contains: null });
    expect(result.note).toContain('offer.example');
    expect(result.checks).toEqual([
      { name: 'status', ok: true, actual: 302 },
      { name: 'host', ok: true, actual: 'offer.example' },
    ]);
  });

  it('stops a redirect loop at 5 hops with a note', async () => {
    const calls: Call[] = [];
    const result = await probeUrl(
      { url: 'https://shop.example/a', expect: { status: 200 } },
      deps({ 'https://shop.example/a': redirect('/b'), 'https://shop.example/b': redirect('/a') }, calls),
    );

    expect(calls).toHaveLength(5);
    expect(result.hops).toHaveLength(5);
    expect(result.hops.every((hop) => hop.status === 301)).toBe(true);
    expect(result.final).toBeNull();
    expect(result.note).toMatch(/5 hops/);
    expect(result.checks).toEqual([{ name: 'status', ok: false, actual: null }]);
    expect(result.status).toBe(0);
    expect(result.failedChecks).toBe(1);
  });

  it('reports actual values for failed and passed checks, reading the body only when asked', async () => {
    const calls: Call[] = [];
    const result = await probeUrl(
      { url: 'https://shop.example/lp', expect: { status: 200, host: 'Shop.Example', contains: 'Sold out' } },
      deps({ 'https://shop.example/lp': page('<h1>Welcome</h1>', 404) }, calls),
    );

    expect(result.final).toEqual({ url: 'https://shop.example/lp', status: 404, host: 'shop.example', contains: false });
    expect(result.checks).toEqual([
      { name: 'status', ok: false, actual: 404 },
      { name: 'host', ok: true, actual: 'shop.example' },
      { name: 'contains', ok: false, actual: false },
    ]);
    expect(result.status).toBe(404);
    expect(result.failedChecks).toBe(2);

    const found = await probeUrl(
      { url: 'https://shop.example/lp', expect: { contains: 'Welcome' } },
      deps({ 'https://shop.example/lp': page() }, []),
    );
    expect(found.checks).toEqual([{ name: 'contains', ok: true, actual: true }]);
  });

  it('reads at most 512 KB of the final body', async () => {
    const tail = 'needle';
    const big = `${'a'.repeat(512 * 1024)}${tail}`;
    const result = await probeUrl(
      { url: 'https://shop.example/big', expect: { contains: tail } },
      deps({ 'https://shop.example/big': page(big) }, []),
    );
    expect(result.final?.contains).toBe(false);
  });

  it('turns a failed hop into a note instead of throwing', async () => {
    const result = await probeUrl(
      { url: 'https://shop.example/a', expect: { status: 200 } },
      {
        ...deps({}, []),
        fetch: async () => {
          throw new Error('timed out');
        },
      },
    );
    expect(result.hops).toEqual([]);
    expect(result.final).toBeNull();
    expect(result.status).toBe(0);
    expect(result.failedChecks).toBe(1);
    expect(result.note).toContain('timed out');
    expect(result.checks).toEqual([{ name: 'status', ok: false, actual: null }]);
  });
});

type Listener = (arg: unknown) => unknown;

function fakeBrowser(script: { requests: string[]; status: number; finalUrl: string; title: string }) {
  const continued: { url: string; headers: Record<string, string> }[] = [];
  let closed = false;
  const listeners = new Map<string, Listener[]>();
  const emit = async (event: string, arg: unknown) => {
    for (const l of listeners.get(event) ?? []) await l(arg);
  };
  const browser: RenderBrowserLike = {
    async newPage() {
      return {
        on(event: string, listener: Listener) {
          listeners.set(event, [...(listeners.get(event) ?? []), listener]);
        },
        async setRequestInterception() {},
        async goto() {
          for (const url of script.requests) {
            await emit('request', {
              url: () => url,
              headers: () => ({ accept: '*/*', [PROBE_HEADER]: 'stale' }),
              continue: async (o?: { headers?: Record<string, string> }) => {
                continued.push({ url, headers: o?.headers ?? {} });
              },
            });
          }
          await emit('console', { type: () => 'error', text: () => 'boom' });
          await emit('console', { type: () => 'log', text: () => 'fine' });
          await emit('pageerror', new Error('uncaught'));
          await emit('requestfailed', { url: () => 'https://cdn.example/x.js', failure: () => ({ errorText: 'net::ERR_FAILED' }) });
          await emit('response', { url: () => 'https://shop.example/missing.png', status: () => 404 });
          return { url: () => script.finalUrl, status: () => script.status };
        },
        url: () => script.finalUrl,
        title: async () => script.title,
      } as never;
    },
    async close() {
      closed = true;
    },
  };
  return { browser, continued, closed: () => closed };
}

function renderDeps(browser: RenderBrowserLike): RenderDeps {
  return {
    backend: async () => ({ kind: 'binding', binding: { fake: true } }),
    launch: async () => browser,
    fetch: async () => {
      throw new Error('the binding backend must not call the REST API');
    },
    hostMatcher: async () => (host) => tenant.has(host),
    secret: async () => secret,
  };
}

describe('renderPage', () => {
  it('rejects a host outside the tenant before launching a browser', async () => {
    const launch = vi.fn();
    await expect(renderPage({ url: 'https://evil.example/' }, { ...renderDeps(fakeBrowser({ requests: [], status: 200, finalUrl: '', title: '' }).browser), launch })).rejects.toThrow(McpRequestError);
    expect(launch).not.toHaveBeenCalled();
  });

  it('signs only requests to the page host and reports errors and failed requests', async () => {
    const fake = fakeBrowser({
      requests: ['https://shop.example/lp?a=1', 'https://shop.example/assets/app.js', 'https://go.shop.example/x', 'https://cdn.example/x.js'],
      status: 200,
      finalUrl: 'https://shop.example/lp?a=1',
      title: 'Landing',
    });
    const result = await renderPage({ url: 'https://shop.example/lp?a=1', as: 'blocked' }, renderDeps(fake.browser));

    expect(result).toEqual({
      finalUrl: 'https://shop.example/lp?a=1',
      status: 200,
      title: 'Landing',
      consoleErrors: ['boom', 'uncaught'],
      failedRequests: [
        { url: 'https://cdn.example/x.js', error: 'net::ERR_FAILED' },
        { url: 'https://shop.example/missing.png', error: 'HTTP 404' },
      ],
    });
    const byUrl = Object.fromEntries(fake.continued.map((c) => [c.url, c.headers]));
    expect(await verifyProbe({ header: byUrl['https://shop.example/lp?a=1'][PROBE_HEADER], secret, host: 'shop.example', path: '/lp' })).toEqual({ side: 'blocked' });
    expect(await verifyProbe({ header: byUrl['https://shop.example/assets/app.js'][PROBE_HEADER], secret, host: 'shop.example', path: '/assets/app.js' })).toEqual({ side: 'blocked' });
    expect(byUrl['https://go.shop.example/x'][PROBE_HEADER]).toBeUndefined();
    expect(byUrl['https://cdn.example/x.js'][PROBE_HEADER]).toBeUndefined();
    expect(byUrl['https://cdn.example/x.js'].accept).toBe('*/*');
    expect(fake.closed()).toBe(true);
  });
});

const credentials = { accountId: 'acc-9f3e', apiToken: 'tok-very-secret' };

function apiDeps(responses: Array<() => Response>, calls: Call[]): RenderDeps {
  return {
    backend: async () => ({ kind: 'api', credentials }),
    launch: async () => {
      throw new Error('the API backend must not launch a browser');
    },
    fetch: async (url, opts) => {
      calls.push({ url, opts });
      const next = responses.shift();
      if (!next) throw new Error(`unexpected fetch ${url}`);
      return next();
    },
    hostMatcher: async () => (host) => tenant.has(host),
    secret: async () => secret,
  };
}

const apiJson = (body: unknown, status = 200, headers: Record<string, string> = {}) => () =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

const API_NOTE =
  'Console errors and failed requests need the Workers Browser Rendering binding; this result came from the Browser Rendering API.';

describe('renderPage with the Browser Rendering API', () => {
  it('rejects a host outside the tenant before any fetch', async () => {
    const calls: Call[] = [];
    await expect(renderPage({ url: 'https://evil.example/' }, apiDeps([], calls))).rejects.toThrow(McpRequestError);
    expect(calls).toEqual([]);
  });

  it('says how to enable it when no backend is configured', async () => {
    const deps = { ...apiDeps([], []), backend: async () => null };
    await expect(renderPage({ url: 'https://shop.example/' }, deps)).rejects.toThrow(/Settings → Integrations/);
  });

  it('posts a signed render request for the page host and path', async () => {
    const calls: Call[] = [];
    await renderPage(
      { url: 'https://go.shop.example/lp/a?x=1', as: 'blocked' },
      apiDeps([apiJson({ success: true, result: '<title>T</title>' })], calls),
    );

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.cloudflare.com/client/v4/accounts/acc-9f3e/browser-rendering/content?cacheTTL=0');
    expect(calls[0].opts).toMatchObject({ method: 'POST', schemes: ['https:'], timeoutMs: 20_000, maxBytes: 2 * 1024 * 1024 });
    expect(new Headers(calls[0].opts.headers).get('authorization')).toBe('Bearer tok-very-secret');
    const body = JSON.parse(calls[0].opts.body as string);
    expect(body.url).toBe('https://go.shop.example/lp/a?x=1');
    expect(body.gotoOptions).toEqual({ waitUntil: 'networkidle2', timeout: 15_000 });
    expect(Object.keys(body.setExtraHTTPHeaders)).toEqual([PROBE_HEADER]);
    const signed = body.setExtraHTTPHeaders[PROBE_HEADER];
    expect(await verifyProbe({ header: signed, secret, host: 'go.shop.example', path: '/lp/a' })).toEqual({ side: 'blocked' });
    expect(await verifyProbe({ header: signed, secret, host: 'shop.example', path: '/lp/a' })).toBeNull();
  });

  it('maps meta when present', async () => {
    const result = await renderPage(
      { url: 'https://shop.example/a' },
      apiDeps([apiJson({ success: true, result: '<title>Ignored</title>', meta: { finalUrl: 'https://shop.example/b', status: 404, title: 'Not found' } })], []),
    );
    expect(result).toEqual({
      finalUrl: 'https://shop.example/b',
      status: 404,
      title: 'Not found',
      consoleErrors: [],
      failedRequests: [],
      note: API_NOTE,
    });
  });

  it('falls back to the requested url, a null status and the HTML title without meta', async () => {
    const result = await renderPage(
      { url: 'https://shop.example/a' },
      apiDeps([apiJson({ success: true, result: '<html><head><TITLE>\n  Fish &amp; Chips  </TITLE></head></html>' })], []),
    );
    expect(result).toEqual({
      finalUrl: 'https://shop.example/a',
      status: null,
      title: 'Fish & Chips',
      consoleErrors: [],
      failedRequests: [],
      note: API_NOTE,
    });
  });

  it('retries once on browser-run after a 404', async () => {
    const calls: Call[] = [];
    const result = await renderPage(
      { url: 'https://shop.example/a' },
      apiDeps([apiJson({ success: false }, 404), apiJson({ success: true, result: '<title>x</title>' })], calls),
    );
    expect(result.title).toBe('x');
    expect(calls.map((c) => c.url)).toEqual([
      'https://api.cloudflare.com/client/v4/accounts/acc-9f3e/browser-rendering/content?cacheTTL=0',
      'https://api.cloudflare.com/client/v4/accounts/acc-9f3e/browser-run/content?cacheTTL=0',
    ]);
  });

  it('turns API failures into messages without the token or account ID', async () => {
    const cases: Array<[() => Response, RegExp]> = [
      [apiJson({ success: false, errors: [{ code: 1, message: 'Navigation failed for account acc-9f3e with tok-very-secret' }] }), /could not render/],
      [apiJson({ success: false, errors: [{ code: 10000, message: 'Authentication error' }] }, 401), /Browser Rendering - Edit/],
      [apiJson({ success: false }, 403), /Browser Rendering - Edit/],
      [apiJson({ success: false }, 429, { 'retry-after': '42' }), /retry after 42 seconds/],
    ];
    for (const [response, pattern] of cases) {
      const error = await renderPage({ url: 'https://shop.example/a' }, apiDeps([response], [])).then(
        () => null,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(McpRequestError);
      const message = (error as Error).message;
      expect(message).toMatch(pattern);
      expect(message).not.toContain('acc-9f3e');
      expect(message).not.toContain('tok-very-secret');
    }
  });

  it('turns a failed request into a clear message', async () => {
    const deps = {
      ...apiDeps([], []),
      fetch: async () => {
        throw new Error('connect failed to api.cloudflare.com/client/v4/accounts/acc-9f3e');
      },
    };
    const error = await renderPage({ url: 'https://shop.example/a' }, deps).then(() => new Error('resolved'), (e: unknown) => e as Error);
    expect(error).toBeInstanceOf(McpRequestError);
    expect(error.message).toMatch(/Browser Rendering API/);
    expect(error.message).not.toContain('acc-9f3e');
  });
});

describe('probe tool definitions', () => {
  const byName = (name: string) => probeTools().find((t) => t.name === name)!;

  it('are read tools behind PAGES', () => {
    for (const name of ['probe_url', 'render_page']) {
      expect(byName(name)).toMatchObject({ requiredFeature: 'PAGES', writeAccess: false });
    }
    expect(byName('probe_url').isAvailable).toBeUndefined();
  });

  it('offers render_page with a BROWSER binding or a Browser Rendering API key', async () => {
    expect(await byName('render_page').isAvailable!()).toBe(false);
    h.credentials = credentials;
    expect(await byName('render_page').isAvailable!()).toBe(true);
    h.credentials = null;
    h.bindings.BROWSER = {};
    expect(await byName('render_page').isAvailable!()).toBe(true);
  });

  it('validates input', () => {
    const schema = byName('probe_url').inputSchema;
    expect(schema.safeParse({ url: 'https://shop.example/', expect: { contains: 'x'.repeat(200) } }).success).toBe(true);
    expect(schema.safeParse({ url: 'https://shop.example/', expect: { contains: 'x'.repeat(201) } }).success).toBe(false);
    expect(schema.safeParse({ url: 'https://shop.example/', as: 'bot' }).success).toBe(false);
    expect(schema.safeParse({ url: 'not a url' }).success).toBe(false);
  });

  it('allows only the current tenant\'s domains when run under a watch run\'s tenant context', async () => {
    const handler = byName('probe_url').handler;
    h.fetched = [];
    const own = await runWithContext({ tenantId: 't1' }, () => handler({ url: 'https://shop.example/lp' }, { locals: {} }));
    expect(own).toMatchObject({ status: 200, failedChecks: 0 });
    await expect(
      runWithContext({ tenantId: 't1' }, () => handler({ url: 'https://other-tenant.example/' }, { locals: {} })),
    ).rejects.toThrow(McpRequestError);
    const other = await runWithContext({ tenantId: 't2' }, () => handler({ url: 'https://other-tenant.example/' }, { locals: {} }));
    expect(other).toMatchObject({ status: 200 });
    expect(h.fetched).toEqual(['https://shop.example/lp', 'https://other-tenant.example/']);
  });

  it('are never backtested', () => {
    expect(BACKTEST_TOOLS.has('probe_url')).toBe(false);
    expect(BACKTEST_TOOLS.has('render_page')).toBe(false);
  });

  it('loads puppeteer lazily', () => {
    const source = readFileSync(join(__dirname, 'probes.ts'), 'utf8');
    const staticImports = [...source.matchAll(/^import[^;]*from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]);
    expect(staticImports).not.toContain('@cloudflare/puppeteer');
    expect(source).toMatch(/await import\(["']@cloudflare\/puppeteer["']\)/);
  });
});
