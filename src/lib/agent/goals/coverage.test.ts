import { describe, expect, it, vi } from 'vitest';
import type { VisibleFunnels } from '@/lib/plugins/types';
import type { WatchView } from '../watches/types';
import { coversPage, uncoveredLivePages, type LivePage } from './coverage';

const page = (pageId: string, funnelIds: string[] = [], hosts: string[] = ['shop.example.com']): LivePage => ({ pageId, name: `Page ${pageId}`, funnelIds, hosts });

const ALL = { visible: { all: true } as VisibleFunnels, livePages: 1 };

const watch = (forEach: unknown, over: Partial<WatchView> = {}): Pick<WatchView, 'state' | 'spec' | 'ownerId'> => ({
  state: 'ok',
  ownerId: 'u1',
  spec: { forEach, observe: [], judge: { tier: 'A' }, notify: { channels: [] } } as any,
  ...over,
});

describe('coversPage', () => {
  it('a list_live_pages or list_live_links collection without args covers every live page', () => {
    expect(coversPage(watch({ tool: 'list_live_pages', args: {}, key: 'pageId' }), page('p1'), ALL)).toBe(true);
    expect(coversPage(watch({ tool: 'list_live_links', args: { kinds: ['next_step'] }, key: 'key' }), page('p1'), ALL)).toBe(true);
  });

  it('other collections and plain watches do not cover', () => {
    expect(coversPage(watch({ tool: 'list_pages', args: {}, key: 'id' }), page('p1'), ALL)).toBe(false);
    expect(coversPage(watch(undefined), page('p1'), ALL)).toBe(false);
  });

  it('funnelId narrows to pages in that funnel', () => {
    const w = watch({ tool: 'list_live_pages', args: { funnelId: 'f1' }, key: 'pageId' });
    expect(coversPage(w, page('p1', ['f2', 'f1']), ALL)).toBe(true);
    expect(coversPage(w, page('p2', ['f2']), ALL)).toBe(false);
    expect(coversPage(w, page('p3'), ALL)).toBe(false);
  });

  it('host narrows to pages on that domain, compared like the tool does', () => {
    const w = watch({ tool: 'list_live_links', args: { host: ' Shop.Example.com ' }, key: 'key' });
    expect(coversPage(w, page('p1', [], ['other.com', 'shop.example.com']), ALL)).toBe(true);
    expect(coversPage(w, page('p2', [], ['other.com']), ALL)).toBe(false);
  });

  it('funnelId and host both have to match', () => {
    const w = watch({ tool: 'list_live_pages', args: { funnelId: 'f1', host: 'shop.example.com' }, key: 'pageId' });
    expect(coversPage(w, page('p1', ['f1'], ['shop.example.com']), ALL)).toBe(true);
    expect(coversPage(w, page('p2', ['f1'], ['other.com']), ALL)).toBe(false);
    expect(coversPage(w, page('p3', ['f2'], ['shop.example.com']), ALL)).toBe(false);
  });

  it('an empty funnelId or host counts as absent', () => {
    expect(coversPage(watch({ tool: 'list_live_pages', args: { funnelId: '', host: '  ' }, key: 'pageId' }), page('p1'), ALL)).toBe(true);
  });

  it('a paused watch does not cover; alerting and erroring watches still do', () => {
    const forEach = { tool: 'list_live_pages', args: {}, key: 'pageId' };
    expect(coversPage(watch(forEach, { state: 'paused' }), page('p1'), ALL)).toBe(false);
    expect(coversPage(watch(forEach, { state: 'alerting' }), page('p1'), ALL)).toBe(true);
    expect(coversPage(watch(forEach, { state: 'error' }), page('p1'), ALL)).toBe(true);
  });
});

describe('coversPage: owner visibility and narrowing args', () => {
  const live = (pages = 10) => ({ visible: { all: true } as VisibleFunnels, livePages: pages });
  const some = { visible: { all: false, funnelIds: ['f1'] } as VisibleFunnels, livePages: 10 };
  const pagesWatch = (args: Record<string, unknown>) => watch({ tool: 'list_live_pages', args, key: 'pageId' });

  it('an owner limited to some funnels covers only pages in those funnels, never pages without a funnel', () => {
    expect(coversPage(pagesWatch({}), page('p1', ['f2', 'f1']), some)).toBe(true);
    expect(coversPage(pagesWatch({}), page('p2', ['f2']), some)).toBe(false);
    expect(coversPage(pagesWatch({}), page('p3'), some)).toBe(false);
    expect(coversPage(pagesWatch({ funnelId: 'f2' }), page('p4', ['f1', 'f2']), some)).toBe(false);
  });

  it('adOnly, minVisits above 1 and days under 3 narrow below the live pages', () => {
    expect(coversPage(pagesWatch({ adOnly: true }), page('p1'), live())).toBe(false);
    expect(coversPage(pagesWatch({ adOnly: false }), page('p1'), live())).toBe(true);
    expect(coversPage(pagesWatch({ minVisits: 2 }), page('p1'), live())).toBe(false);
    expect(coversPage(pagesWatch({ minVisits: 1 }), page('p1'), live())).toBe(true);
    expect(coversPage(pagesWatch({ minVisits: 0 }), page('p1'), live())).toBe(true);
    expect(coversPage(pagesWatch({ days: 2 }), page('p1'), live())).toBe(false);
    expect(coversPage(pagesWatch({ days: 3 }), page('p1'), live())).toBe(true);
    expect(coversPage(pagesWatch({ days: 30 }), page('p1'), live())).toBe(true);
    expect(coversPage(pagesWatch({ days: '7' }), page('p1'), live())).toBe(false);
  });

  it('an explicit limit below the number of live pages does not cover', () => {
    expect(coversPage(pagesWatch({ limit: 9 }), page('p1'), live(10))).toBe(false);
    expect(coversPage(pagesWatch({ limit: 10 }), page('p1'), live(10))).toBe(true);
    expect(coversPage(watch({ tool: 'list_live_links', args: { limit: 5 }, key: 'key' }), page('p1'), live(10))).toBe(false);
  });
});

describe('uncoveredLivePages', () => {
  const allVisible = async (): Promise<VisibleFunnels> => ({ all: true });

  it('keeps the order of the live pages and drops covered ones', async () => {
    const pages = [page('p1', ['f1']), page('p2', ['f2']), page('p3')];
    const watches = [
      watch({ tool: 'list_live_pages', args: { funnelId: 'f1' }, key: 'pageId' }),
      watch({ tool: 'list_live_pages', args: {}, key: 'pageId' }, { state: 'paused' }),
    ];
    expect((await uncoveredLivePages(pages, watches, allVisible)).map((p) => p.pageId)).toEqual(['p2', 'p3']);
  });

  it('returns every page when there are no watches', async () => {
    expect((await uncoveredLivePages([page('p1')], [], allVisible)).map((p) => p.pageId)).toEqual(['p1']);
  });

  it('resolves each distinct guard owner\'s funnels once', async () => {
    const pages = [page('p1', ['f1']), page('p2', ['f2']), page('p3')];
    const visibleFor = vi.fn(async (ownerId: string): Promise<VisibleFunnels> => (ownerId === 'u1' ? { all: false, funnelIds: ['f1'] } : { all: true }));
    const watches = [
      watch({ tool: 'list_live_pages', args: {}, key: 'pageId' }),
      watch({ tool: 'list_live_links', args: {}, key: 'key' }),
      watch({ tool: 'list_pages', args: {}, key: 'id' }, { ownerId: 'u3' }),
    ];
    expect((await uncoveredLivePages(pages, watches, visibleFor)).map((p) => p.pageId)).toEqual(['p2', 'p3']);
    expect(visibleFor.mock.calls).toEqual([['u1']]);
    watches.push(watch({ tool: 'list_live_pages', args: {}, key: 'pageId' }, { ownerId: 'u2' }));
    expect((await uncoveredLivePages(pages, watches, visibleFor)).map((p) => p.pageId)).toEqual([]);
  });
});
