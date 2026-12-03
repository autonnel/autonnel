import { beforeEach, describe, expect, it, vi } from 'vitest';

const { pageDomainFindMany } = vi.hoisted(() => ({
  pageDomainFindMany: vi.fn(),
}));

vi.mock('@/modules/platform/infra/prisma-tenant-extension', () => ({
  getTenantPrisma: () => ({
    pageDomain: { findMany: pageDomainFindMany },
  }),
}));

import { siblingHostsFor, loadPageHosts, loadPageEntryUrls } from './sibling-hosts';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('siblingHostsFor', () => {
  it('lists the next step hosts except the request host', () => {
    expect(siblingHostsFor(['a.com', 'B.com'], 'A.com')).toEqual(['b.com']);
  });

  it('is empty when the next step has no other host', () => {
    expect(siblingHostsFor([], 'a.com')).toEqual([]);
    expect(siblingHostsFor(['a.com'], 'a.com')).toEqual([]);
  });
});

describe('loadPageHosts', () => {
  it('orders each page host list primary first, then attach order', async () => {
    pageDomainFindMany.mockResolvedValue([
      { pageId: 'p1', domain: { host: 'x.com', isPrimary: false } },
      { pageId: 'p1', domain: { host: 'y.com', isPrimary: false } },
      { pageId: 'p1', domain: { host: 'main.com', isPrimary: true } },
      { pageId: 'p2', domain: { host: 'y.com', isPrimary: false } },
    ]);
    const hosts = await loadPageHosts(['p1', 'p2', 'p3']);
    expect(hosts.get('p1')).toEqual(['main.com', 'x.com', 'y.com']);
    expect(hosts.get('p2')).toEqual(['y.com']);
    expect(hosts.get('p3')).toEqual([]);
    expect(pageDomainFindMany.mock.calls[0][0].orderBy).toEqual([{ createdAt: 'asc' }, { id: 'asc' }]);
  });

  it('puts the default domain first, then primary, then attach order', async () => {
    pageDomainFindMany.mockResolvedValue([
      { pageId: 'p1', isDefault: false, domain: { host: 'x.com', isPrimary: false } },
      { pageId: 'p1', isDefault: false, domain: { host: 'main.com', isPrimary: true } },
      { pageId: 'p1', isDefault: false, domain: { host: 'y.com', isPrimary: false } },
      { pageId: 'p1', isDefault: true, domain: { host: 'Def.com', isPrimary: false } },
    ]);
    expect((await loadPageHosts(['p1'])).get('p1')).toEqual(['def.com', 'main.com', 'x.com', 'y.com']);
  });
});

describe('loadPageEntryUrls', () => {
  it('opens each page on its own domain and per-domain slug, primary first', async () => {
    pageDomainFindMany.mockResolvedValueOnce([
      { pageId: 'p1', slug: 'lp-b', domain: { host: 'Shop-B.test', isPrimary: false } },
      { pageId: 'p1', slug: '/lp', domain: { host: 'shop-a.test', isPrimary: true } },
      { pageId: 'p2', slug: 'offer', domain: { host: 'shop-b.test', isPrimary: false } },
    ]);
    const urls = await loadPageEntryUrls(['p1', 'p2', 'p3']);
    expect(urls.get('p1')).toBe('https://shop-a.test/lp');
    expect(urls.get('p2')).toBe('https://shop-b.test/offer');
    expect(urls.has('p3')).toBe(false);
  });

  it('opens on the preferred host when the page is attached there, else its default domain', async () => {
    const rows = [
      { pageId: 'p1', slug: 'lp', isDefault: true, domain: { host: 'shop-a.test', isPrimary: true } },
      { pageId: 'p1', slug: 'lp-b', isDefault: false, domain: { host: 'shop-b.test', isPrimary: false } },
    ];
    pageDomainFindMany.mockResolvedValueOnce(rows);
    expect((await loadPageEntryUrls(['p1'], 'shop-b.test')).get('p1')).toBe('https://shop-b.test/lp-b');
    pageDomainFindMany.mockResolvedValueOnce(rows);
    expect((await loadPageEntryUrls(['p1'], 'other.test')).get('p1')).toBe('https://shop-a.test/lp');
  });

  it('opens each page on its default domain first', async () => {
    pageDomainFindMany.mockResolvedValueOnce([
      { pageId: 'p1', slug: 'lp', isDefault: false, domain: { host: 'shop-a.test', isPrimary: true } },
      { pageId: 'p1', slug: 'lp', isDefault: true, domain: { host: 'shop-b.test', isPrimary: false } },
    ]);
    expect((await loadPageEntryUrls(['p1'])).get('p1')).toBe('https://shop-b.test/lp');
  });

  it('skips the query when there are no pages', async () => {
    expect((await loadPageEntryUrls([])).size).toBe(0);
    expect(pageDomainFindMany).not.toHaveBeenCalled();
  });
});
