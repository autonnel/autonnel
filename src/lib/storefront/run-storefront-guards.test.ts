import { beforeEach, describe, expect, it, vi } from 'vitest';

const { guards, getStorefrontPageDataById } = vi.hoisted(() => ({
  guards: [] as Array<{ pluginName: string; handle: (...args: any[]) => Promise<any> }>,
  getStorefrontPageDataById: vi.fn(),
}));

vi.mock('@/lib/plugins/registry', () => ({ getStorefrontGuards: () => guards }));
vi.mock('@/composition/plugin-runtime', () => ({ makePluginRuntime: () => ({}) }));
vi.mock('@/lib/logger', () => ({ createLogger: () => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }) }));
vi.mock('./storefront-data.service', () => ({ getStorefrontPageDataById }));

import { runStorefrontGuards } from './run-storefront-guards';

const input = {
  request: new Request('https://shop.example/lp'),
  url: new URL('https://shop.example/lp'),
  pageData: { page: { id: 'p1' } } as any,
  pageSlug: 'lp',
  funnelIdFromQuery: null,
  trackingId: 't1',
  isPreview: false,
};

beforeEach(() => {
  guards.length = 0;
  getStorefrontPageDataById.mockReset();
});

describe('runStorefrontGuards', () => {
  it('hands the original request cf properties to guards', async () => {
    const seen = vi.fn(async () => null);
    guards.push({ pluginName: 'a', handle: seen });
    await runStorefrontGuards({ ...input, locals: { requestCf: { asn: 14618 } } as any });
    expect(seen).toHaveBeenCalledWith(expect.objectContaining({ cf: { asn: 14618 }, path: '/lp' }), expect.anything());
  });

  it('hands a verified probe to guards and null otherwise', async () => {
    const seen = vi.fn(async () => null);
    guards.push({ pluginName: 'a', handle: seen });
    await runStorefrontGuards({ ...input, probe: { side: 'blocked' } });
    expect(seen).toHaveBeenLastCalledWith(expect.objectContaining({ probe: { side: 'blocked' } }), expect.anything());
    await runStorefrontGuards(input);
    expect(seen).toHaveBeenLastCalledWith(expect.objectContaining({ probe: null }), expect.anything());
  });

  it('passes when no guard returns a result', async () => {
    guards.push({ pluginName: 'a', handle: async () => null });
    expect(await runStorefrontGuards(input)).toEqual({ kind: 'pass' });
  });

  it('turns a redirect into a no-store response', async () => {
    guards.push({ pluginName: 'a', handle: async () => ({ kind: 'redirect', url: 'https://x.example/' }) });
    const out = await runStorefrontGuards(input);
    expect(out.kind).toBe('response');
    const res = (out as { response: Response }).response;
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('https://x.example/');
    expect(res.headers.get('Cache-Control')).toContain('no-store');
  });

  it('serves guard html directly', async () => {
    guards.push({ pluginName: 'a', handle: async () => ({ kind: 'html', html: '<p>hi</p>' }) });
    const res = ((await runStorefrontGuards(input)) as { response: Response }).response;
    expect(await res.text()).toBe('<p>hi</p>');
    expect(res.headers.get('Content-Type')).toContain('text/html');
  });

  it('swaps in a published target page by id on the current host', async () => {
    getStorefrontPageDataById.mockResolvedValue({ page: { id: 'safe' } });
    guards.push({ pluginName: 'a', handle: async () => ({ kind: 'page', pageId: 'safe' }) });
    expect(await runStorefrontGuards({ ...input, funnelIdFromQuery: 'f1' })).toEqual({
      kind: 'page',
      pageData: { page: { id: 'safe' } },
    });
    expect(getStorefrontPageDataById).toHaveBeenCalledWith('shop.example', 'safe', 'f1');
  });

  it('lets the request through when the target is missing or is the current page', async () => {
    getStorefrontPageDataById.mockResolvedValue(null);
    guards.push({ pluginName: 'a', handle: async () => ({ kind: 'page', pageId: 'gone' }) });
    expect(await runStorefrontGuards(input)).toEqual({ kind: 'pass' });
    guards[0].handle = async () => ({ kind: 'page', pageId: 'p1' });
    expect(await runStorefrontGuards(input)).toEqual({ kind: 'pass' });
    expect(getStorefrontPageDataById).toHaveBeenCalledTimes(1);
  });

  it('skips a throwing guard and keeps going', async () => {
    guards.push({ pluginName: 'bad', handle: async () => { throw new Error('boom'); } });
    guards.push({ pluginName: 'ok', handle: async () => ({ kind: 'redirect', url: 'https://y.example/' }) });
    expect((await runStorefrontGuards(input)).kind).toBe('response');
  });
});
