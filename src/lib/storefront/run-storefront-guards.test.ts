import { beforeEach, describe, expect, it, vi } from 'vitest';

const { guards, getStorefrontPageDataById, loadEntryFunnelIds } = vi.hoisted(() => ({
  loadEntryFunnelIds: vi.fn(),
  guards: [] as Array<{ pluginName: string; handle: (...args: any[]) => Promise<any> }>,
  getStorefrontPageDataById: vi.fn(),
}));

vi.mock('@/lib/plugins/registry', () => ({ getStorefrontGuards: () => guards }));
vi.mock('@/composition/plugin-runtime', () => ({ makePluginRuntime: () => ({}) }));
vi.mock('@/lib/logger', () => ({ createLogger: () => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }) }));
vi.mock('./entry-funnels', async (original) => ({ ...(await original<typeof import('./entry-funnels')>()), loadEntryFunnelIds }));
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
  loadEntryFunnelIds.mockReset();
  loadEntryFunnelIds.mockResolvedValue([]);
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

  it('tells guards which funnel the request belongs to', async () => {
    const seen = vi.fn(async () => null);
    guards.push({ pluginName: 'a', handle: seen });
    loadEntryFunnelIds.mockResolvedValue(['f1']);
    await runStorefrontGuards({ ...input, funnelIdFromQuery: 'junk' });
    expect(loadEntryFunnelIds).toHaveBeenCalledWith('p1');
    expect(seen).toHaveBeenCalledWith(expect.objectContaining({ funnel: { id: 'f1', entryOf: ['f1'] } }), expect.anything());
  });

  it('takes the funnel from its URL over the query and the shared first page', async () => {
    const seen = vi.fn(async () => null);
    guards.push({ pluginName: 'a', handle: seen });
    loadEntryFunnelIds.mockResolvedValue(['f1', 'f2']);
    const pageData = { ...input.pageData, urlFunnelId: 'f2' };
    await runStorefrontGuards({ ...input, pageData, funnelIdFromQuery: 'f1' });
    expect(seen).toHaveBeenLastCalledWith(expect.objectContaining({ funnel: { id: 'f2', entryOf: ['f1', 'f2'] } }), expect.anything());
    // The cached entry list can lag a step change; the funnel is still known.
    loadEntryFunnelIds.mockResolvedValue(['f1']);
    await runStorefrontGuards({ ...input, pageData });
    expect(seen).toHaveBeenLastCalledWith(expect.objectContaining({ funnel: { id: 'f2', entryOf: ['f1', 'f2'] } }), expect.anything());
    loadEntryFunnelIds.mockRejectedValue(new Error('db down'));
    await runStorefrontGuards({ ...input, pageData });
    expect(seen).toHaveBeenLastCalledWith(expect.objectContaining({ funnel: { id: 'f2', entryOf: ['f2'] } }), expect.anything());
  });

  it('does not look funnels up when no guard is registered', async () => {
    await runStorefrontGuards(input);
    expect(loadEntryFunnelIds).not.toHaveBeenCalled();
  });

  it('still runs guards when the funnel lookup fails', async () => {
    const seen = vi.fn(async () => null);
    guards.push({ pluginName: 'a', handle: seen });
    loadEntryFunnelIds.mockRejectedValue(new Error('db down'));
    await runStorefrontGuards(input);
    expect(seen).toHaveBeenCalledWith(expect.objectContaining({ funnel: { id: null, entryOf: [] } }), expect.anything());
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
      visitFunnelId: null,
    });
    expect(getStorefrontPageDataById).toHaveBeenCalledWith('shop.example', 'safe', 'f1');
  });

  it('keeps the funnel of the URL on a swapped page that is one of its steps', async () => {
    getStorefrontPageDataById.mockImplementation(async (_host, id, funnelId) => ({ page: { id }, funnelId }));
    guards.push({ pluginName: 'a', handle: async () => ({ kind: 'page', pageId: 'real' }) });
    const pageData = { ...input.pageData, urlFunnelId: 'f2' };
    expect(await runStorefrontGuards({ ...input, pageData, funnelIdFromQuery: 'f1' })).toEqual({
      kind: 'page',
      pageData: { page: { id: 'real' }, funnelId: 'f2', urlFunnelId: 'f2' },
      visitFunnelId: 'f2',
    });
  });

  it('resolves a swapped page outside the funnel of the URL as before', async () => {
    getStorefrontPageDataById.mockImplementation(async (_host, id, funnelId) => ({ page: { id }, funnelId: funnelId ? null : 'other' }));
    guards.push({ pluginName: 'a', handle: async () => ({ kind: 'page', pageId: 'safe' }) });
    const pageData = { ...input.pageData, urlFunnelId: 'f2' };
    expect(await runStorefrontGuards({ ...input, pageData })).toEqual({ kind: 'page', pageData: { page: { id: 'safe' }, funnelId: 'other' }, visitFunnelId: 'f2' });
  });

  it('keeps the visit with the requested funnel when the shown page belongs to another', async () => {
    getStorefrontPageDataById.mockResolvedValue({ page: { id: 'white' }, funnelId: 'fWhite' });
    guards.push({ pluginName: 'a', handle: async () => ({ kind: 'page', pageId: 'white' }) });
    loadEntryFunnelIds.mockResolvedValue(['fAd']);
    expect(await runStorefrontGuards(input)).toMatchObject({ pageData: { funnelId: 'fWhite' }, visitFunnelId: 'fAd' });
    // Shared first page without a funnelId in the URL: same funnel as an unswapped view.
    loadEntryFunnelIds.mockResolvedValue(['fAd', 'fAd2']);
    const pageData = { ...input.pageData, funnelId: 'fAd2' };
    expect(await runStorefrontGuards({ ...input, pageData })).toMatchObject({ visitFunnelId: 'fAd2' });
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
