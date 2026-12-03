import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AuditEntryInput } from '@/lib/audit/types';

const h = vi.hoisted(() => ({
  entries: [] as AuditEntryInput[],
  snapshots: [] as string[][],
  hosts: [] as Array<string | undefined>,
  linksThrow: false,
}));

vi.mock('@/lib/pages/page-links', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/pages/page-links')>();
  return {
    ...real,
    contentLinkUrls: (input: Parameters<typeof real.contentLinkUrls>[0]) => {
      if (h.linksThrow) throw new Error('boom');
      return real.contentLinkUrls(input);
    },
  };
});

vi.mock('@/lib/audit/record', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audit/record')>()),
  recordAudit: (entry: AuditEntryInput) => h.entries.push(entry),
}));
vi.mock('@/lib/audit/snapshot', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audit/snapshot')>()),
  auditPagesBefore: async (ids: string[], host?: string) => {
    h.snapshots.push(ids);
    h.hosts.push(host);
    return { pageIds: ids, pageRefs: ids.map((pageId) => ({ pageId, url: `https://before/${pageId}`, funnelIds: [] })) };
  },
}));

import { PageDashboardService, type PageDetailBase } from './page-dashboard-service';
import { detail, FakeDomains, FakeRepo } from './page-dashboard-service.fixtures';
import { auditContentHash } from '@/lib/audit/record';

describe('PageDashboardService audit entries', () => {
  let repo: FakeRepo;
  let domains: FakeDomains;
  let svc: PageDashboardService;
  const names = () => new Map([...repo.rows.values()].map((r) => [r.id, r.name]));
  const seed = (id: string, slug: string, domainIds: string[], over: Partial<PageDetailBase> = {}) => {
    repo.rows.set(id, detail({ id, slug, name: id, ...over }));
    domains.write(id, slug, domainIds);
  };
  const actions = () => h.entries.map((e) => e.action);
  const only = (action: string) => {
    const hits = h.entries.filter((e) => e.action === action);
    expect(hits).toHaveLength(1);
    return hits[0];
  };

  beforeEach(() => {
    h.entries.length = 0;
    h.snapshots.length = 0;
    h.hosts.length = 0;
    repo = new FakeRepo();
    domains = new FakeDomains(names);
    repo.domains = domains;
    svc = new PageDashboardService({ pages: repo, pageDomains: domains });
  });

  it('page.created on create', async () => {
    const page = await svc.create({ name: 'Landing', slug: 'lp', type: 'custom' });
    expect(actions()).toEqual(['page.created']);
    expect(only('page.created')).toMatchObject({
      entityType: 'page',
      entityId: page.id,
      entityLabel: 'Landing',
      context: { pageIds: [page.id] },
    });
    expect(only('page.created').changes).toEqual(expect.arrayContaining([{ field: 'slug', before: null, after: 'lp' }]));
  });

  it('page.created on copy, naming the source', async () => {
    seed('p1', 'home', ['d1']);
    const copy = await svc.copy({ sourcePageId: 'p1' });
    const entry = only('page.created');
    expect(entry.entityId).toBe(copy.id);
    expect(entry.changes).toEqual(expect.arrayContaining([{ field: 'copiedFrom', before: null, after: 'p1' }]));
  });

  it('page.content_saved on copy onto an existing page', async () => {
    seed('p1', 'a', ['d1'], { draftData: { v: 1 } });
    seed('p2', 'b', ['d1'], { draftData: { v: 2 } });
    await svc.copy({ sourcePageId: 'p1', targetPageId: 'p2' });
    expect(only('page.content_saved')).toMatchObject({ entityId: 'p2', context: { pageIds: ['p2'] } });
  });

  it('page.content_saved with content hashes, coalesced, on a draft save', async () => {
    seed('p1', 'home', ['d1'], { draftData: { v: 1 } });
    await svc.update('p1', { draftData: { v: 2 } });
    expect(actions()).toEqual(['page.content_saved']);
    expect(only('page.content_saved')).toMatchObject({
      entityId: 'p1',
      coalesce: true,
      changes: [{ field: 'content', before: auditContentHash({ draftData: { v: 1 }, draftHtml: null }), after: auditContentHash({ draftData: { v: 2 }, draftHtml: null }) }],
      context: { pageIds: ['p1'] },
    });
  });

  it('no content entry when the saved content is unchanged', async () => {
    seed('p1', 'home', ['d1'], { draftData: { v: 1 } });
    await svc.update('p1', { draftData: { v: 1 } });
    expect(h.entries).toEqual([]);
  });

  it('page.published, never coalesced, with the live content hash', async () => {
    seed('p1', 'home', ['d1'], { draftData: { v: 3 } });
    await svc.update('p1', { status: 'PUBLISHED' });
    const entry = only('page.published');
    expect(actions()).toEqual(['page.published']);
    expect(entry.coalesce).toBeFalsy();
    expect(entry.changes).toEqual(expect.arrayContaining([{ field: 'status', before: 'DRAFT', after: 'PUBLISHED' }]));
    expect(entry.changes?.find((c) => c.field === 'published')?.after).toBe(auditContentHash({ publishedData: { v: 3 }, htmlContent: null, settings: null }));
  });

  it('content and publish in one call give one entry each', async () => {
    seed('p1', 'home', ['d1'], { draftData: { v: 1 } });
    await svc.update('p1', { draftData: { v: 2 }, status: 'PUBLISHED' });
    expect(actions().sort()).toEqual(['page.content_saved', 'page.published']);
  });

  it('a direct publishedData write is a live change: page.published, not a coalesced draft save', async () => {
    seed('p1', 'home', ['d1'], { status: 'PUBLISHED', draftData: { v: 1 }, publishedData: { v: 1 } });
    await svc.update('p1', { publishedData: { v: 2 } });
    expect(actions()).toEqual(['page.published']);
    const entry = only('page.published');
    expect(entry.coalesce).toBeFalsy();
    expect(entry.changes).toEqual([
      {
        field: 'published',
        before: auditContentHash({ publishedData: { v: 1 }, htmlContent: null, settings: null }),
        after: auditContentHash({ publishedData: { v: 2 }, htmlContent: null, settings: null }),
      },
    ]);
  });

  it('an htmlContent write on an HTML page is a live change', async () => {
    seed('p1', 'home', ['d1'], { editorType: 'HTML', status: 'PUBLISHED', htmlContent: '<p>a</p>', draftHtml: '<p>a</p>' });
    await svc.update('p1', { htmlContent: '<p>b</p>' });
    expect(actions()).toEqual(['page.published']);
  });

  it('a live settings write is a live change, not a settings update', async () => {
    seed('p1', 'home', ['d1'], { settings: { headContent: '' } });
    await svc.update('p1', { settings: { headContent: '<script>x</script>' } });
    expect(actions()).toEqual(['page.published']);
  });

  it('an unchanged live write records nothing', async () => {
    seed('p1', 'home', ['d1'], { htmlContent: '<p>a</p>' });
    await svc.update('p1', { htmlContent: '<p>a</p>' });
    expect(h.entries).toEqual([]);
  });

  describe('page.links_changed', () => {
    const doc = (...hrefs: string[]) => ({ root: { props: {} }, content: hrefs.map((href, i) => ({ type: 'Button', props: { id: `b${i}`, href } })) });

    it('on publish, with the added and removed links resolved on the default domain', async () => {
      seed('p1', 'lp', ['d1'], { status: 'PUBLISHED', publishedData: doc('/checkout', 'https://partner.example/x'), draftData: doc('/gone-page', 'https://partner.example/x') });
      await svc.update('p1', { status: 'PUBLISHED' });
      expect(actions()).toEqual(['page.published', 'page.links_changed']);
      const entry = only('page.links_changed');
      expect(entry).toMatchObject({ entityType: 'page', entityId: 'p1', entityLabel: 'p1', context: { pageIds: ['p1'] } });
      expect(entry.summary).toBe('Links of page "p1" changed: 1 added, 1 removed');
      expect(entry.changes).toEqual([
        { field: 'links.added', before: null, after: '["https://a.com/gone-page"]' },
        { field: 'links.removed', before: '["https://a.com/checkout"]', after: null },
      ]);
    });

    it('not recorded when the links are unchanged', async () => {
      seed('p1', 'lp', ['d1'], { status: 'PUBLISHED', publishedData: doc('/checkout'), draftData: { ...doc('/checkout'), root: { props: { title: 'New' } } } });
      await svc.update('p1', { status: 'PUBLISHED' });
      expect(actions()).toEqual(['page.published']);
    });

    it('on a direct live HTML write', async () => {
      seed('p1', 'lp', ['d1'], { editorType: 'HTML', status: 'PUBLISHED', htmlContent: '<a href="/a">a</a>', draftHtml: '<a href="/a">a</a>' });
      await svc.update('p1', { htmlContent: '<a href="/b">b</a>' });
      expect(actions()).toEqual(['page.published', 'page.links_changed']);
      expect(only('page.links_changed').changes).toEqual([
        { field: 'links.added', before: null, after: '["https://a.com/b"]' },
        { field: 'links.removed', before: '["https://a.com/a"]', after: null },
      ]);
    });

    it('not recorded on a first publish or a republish after unpublishing', async () => {
      seed('p1', 'lp', ['d1'], { draftData: doc('/checkout') });
      await svc.update('p1', { status: 'PUBLISHED' });
      seed('p2', 'lp2', ['d1'], { status: 'DRAFT', publishedData: doc('/old'), draftData: doc('/new') });
      await svc.update('p2', { status: 'PUBLISHED' });
      expect(actions()).toEqual(['page.published', 'page.published']);
    });

    it('a rich-text inline link edited to another page is a links change', async () => {
      const rich = (href: string) => ({ root: { props: {} }, content: [{ type: 'RichTextBlock', props: { id: 'r1', content: `<p>Hurry, <a href="${href}">claim yours</a></p>` } }] });
      seed('p1', 'lp', ['d1'], { status: 'PUBLISHED', publishedData: rich('/offer'), draftData: rich('/offer-gone') });
      await svc.update('p1', { status: 'PUBLISHED' });
      expect(only('page.links_changed').changes).toEqual([
        { field: 'links.added', before: null, after: '["https://a.com/offer-gone"]' },
        { field: 'links.removed', before: '["https://a.com/offer"]', after: null },
      ]);
    });

    it('shortens a very long URL instead of dropping it', async () => {
      const long = `/offer?${'x'.repeat(300)}`;
      seed('p1', 'lp', ['d1'], { status: 'PUBLISHED', publishedData: doc(), draftData: doc(long) });
      await svc.update('p1', { status: 'PUBLISHED' });
      const added = JSON.parse(only('page.links_changed').changes?.[0].after as string) as string[];
      expect(added).toHaveLength(1);
      expect(added[0].startsWith('https://a.com/offer?xxx')).toBe(true);
      expect(added[0].endsWith('...')).toBe(true);
    });

    it('not recorded for a draft save', async () => {
      seed('p1', 'lp', ['d1'], { status: 'PUBLISHED', publishedData: doc('/a'), draftData: doc('/a') });
      await svc.update('p1', { draftData: doc('/b') });
      expect(actions()).toEqual(['page.content_saved']);
    });

    it('keeps the list within the value limit and says how many were left out', async () => {
      const many = Array.from({ length: 30 }, (_, i) => `/page-number-${String(i).padStart(2, '0')}`);
      seed('p1', 'lp', ['d1'], { status: 'PUBLISHED', publishedData: doc('/keep'), draftData: doc('/keep', ...many) });
      await svc.update('p1', { status: 'PUBLISHED' });
      const added = only('page.links_changed').changes?.[0].after as string;
      expect(added.length).toBeLessThanOrEqual(200);
      const list = JSON.parse(added) as string[];
      expect(list.at(-1)).toMatch(/^\+\d+ more$/);
      expect(list[0]).toBe('https://a.com/page-number-00');
      expect(only('page.links_changed').summary).toContain('30 added');
    });

    it('never fails the publish when link extraction throws', async () => {
      h.linksThrow = true;
      try {
        seed('p1', 'lp', ['d1'], { status: 'PUBLISHED', publishedData: doc('/a'), draftData: doc('/b') });
        await expect(svc.update('p1', { status: 'PUBLISHED' })).resolves.toMatchObject({ id: 'p1' });
        expect(actions()).toEqual(['page.published']);
      } finally {
        h.linksThrow = false;
      }
    });
  });

  it('page.unpublished when a live page goes back to draft', async () => {
    seed('p1', 'home', ['d1'], { status: 'PUBLISHED' });
    await svc.update('p1', { status: 'DRAFT' });
    expect(only('page.unpublished').changes).toEqual([{ field: 'status', before: 'PUBLISHED', after: 'DRAFT' }]);
  });

  it('page.slug_changed with the pages as they were before the change', async () => {
    seed('p1', 'home', ['d1']);
    await svc.update('p1', { slug: 'start' });
    const entry = only('page.slug_changed');
    expect(actions()).toEqual(['page.slug_changed']);
    expect(entry.changes).toEqual([{ field: 'slug', before: 'home', after: 'start' }]);
    expect(entry.context?.pageRefs).toEqual([{ pageId: 'p1', url: 'https://before/p1', funnelIds: [] }]);
  });

  it('page.domains_changed with the before snapshot', async () => {
    seed('p1', 'home', ['d1']);
    await svc.update('p1', { domainIds: ['d1', 'd2'] });
    const entry = only('page.domains_changed');
    expect(actions()).toEqual(['page.domains_changed']);
    expect(entry.changes).toEqual([{ field: 'domains', before: 'a.com', after: 'a.com, b.com' }]);
    expect(entry.context?.pageRefs?.[0].url).toBe('https://before/p1');
  });

  it('page.updated for name, meta, settings and plan changes', async () => {
    seed('p1', 'home', ['d1'], { meta: { title: 'Old' } });
    await svc.update('p1', { name: 'Renamed', meta: { title: 'New' } });
    const entry = only('page.updated');
    expect(actions()).toEqual(['page.updated']);
    expect(entry.changes).toEqual([
      { field: 'name', before: 'p1', after: 'Renamed' },
      { field: 'meta.title', before: 'Old', after: 'New' },
    ]);
    expect(entry.entityLabel).toBe('Renamed');
  });

  it('nothing is recorded when the update fails', async () => {
    seed('p1', 'home', ['d1']);
    seed('p2', 'taken', ['d1']);
    await expect(svc.update('p1', { slug: 'taken', name: 'x' })).rejects.toThrow();
    expect(h.entries).toEqual([]);
  });

  it('page.deleted with the former URL captured before deleting', async () => {
    seed('p1', 'home', ['d1'], { name: 'Home' });
    await svc.delete('p1');
    const entry = only('page.deleted');
    expect(entry).toMatchObject({ entityType: 'page', entityId: 'p1', entityLabel: 'Home' });
    expect(entry.context?.pageRefs).toEqual([{ pageId: 'p1', url: 'https://before/p1', funnelIds: [] }]);
  });

  it('page.domains_changed per attached page', async () => {
    domains.realAttach = true;
    seed('p1', 'a', ['d1']);
    seed('p2', 'b', ['d1']);
    await svc.attachToDomain('d2', ['p1', 'p2']);
    expect(actions()).toEqual(['page.domains_changed', 'page.domains_changed']);
    expect(h.entries.map((e) => e.entityId)).toEqual(['p1', 'p2']);
    expect(h.entries[0].changes).toEqual([{ field: 'domains', before: 'a.com', after: 'a.com, b.com' }]);
    expect(h.entries[0].context?.pageRefs?.[0].url).toBe('https://before/p1');
  });

  it('page.domains_changed per detached page, with the URL before detaching', async () => {
    seed('p1', 'a', ['d1', 'd2']);
    await svc.detachFromDomain('d2', ['p1']);
    const entry = only('page.domains_changed');
    expect(entry.changes).toEqual([{ field: 'domains', before: 'a.com, b.com', after: 'a.com' }]);
    expect(h.hosts).toEqual(['b.com']);
    expect(entry.context?.pageRefs?.[0].url).toBe('https://before/p1');
  });

  describe('a failing audit-only read never fails the committed change', () => {
    const failAfter = (calls: number) => {
      const real = domains.listForPages.bind(domains);
      let n = 0;
      domains.listForPages = async (ids: string[]) => {
        if (++n > calls) throw new Error('db down');
        return real(ids);
      };
    };

    it('attach succeeds when the read after it fails', async () => {
      domains.realAttach = true;
      seed('p1', 'a', ['d1']);
      failAfter(2);
      await expect(svc.attachToDomain('d2', ['p1'])).resolves.toMatchObject({ attached: ['p1'] });
      expect(domains.links.some((l) => l.pageId === 'p1' && l.domainId === 'd2')).toBe(true);
      expect(actions()).toEqual([]);
    });

    it('detach succeeds when the read after it fails', async () => {
      seed('p1', 'a', ['d1', 'd2']);
      failAfter(2);
      await expect(svc.detachFromDomain('d2', ['p1'])).resolves.toBeUndefined();
      expect(domains.detachCalls).toEqual([{ domainId: 'd2', pageIds: ['p1'] }]);
    });

    it('copy onto a page succeeds when the read of the replaced content fails', async () => {
      seed('p1', 'a', ['d1'], { draftData: { v: 1 } });
      seed('p2', 'b', ['d1'], { draftData: { v: 2 } });
      const real = repo.findDetail.bind(repo);
      repo.findDetail = async (id: string) => {
        if (id === 'p2') throw new Error('db down');
        return real(id);
      };
      await expect(svc.copy({ sourcePageId: 'p1', targetPageId: 'p2' })).resolves.toMatchObject({ id: 'p2' });
      expect(only('page.content_saved').changes?.[0]).toMatchObject({ field: 'content', before: null });
    });
  });
});
