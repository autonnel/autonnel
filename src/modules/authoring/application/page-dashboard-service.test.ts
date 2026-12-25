import { vi, describe, it, expect, beforeEach } from 'vitest';

// Audit rows are covered by the *.audit tests; here they would only hit the dummy test database.
vi.mock('@/lib/audit/record', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audit/record')>()),
  recordAudit: () => undefined,
}));
vi.mock('@/lib/audit/snapshot', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audit/snapshot')>()),
  auditPagesBefore: async (pageIds: string[]) => ({ pageIds }),
  auditFunnelBefore: async () => ({ name: null, pageIds: [] }),
  auditDomainBefore: async () => ({ host: null, pageIds: [] }),
  recordDomainAudit: async () => undefined,
  recordDomainSettings: async () => undefined,
}));
import { PageDashboardService, PageDashboardError, type PageDetailBase } from './page-dashboard-service';
import { detail, FakeDomains, FakeRepo } from './page-dashboard-service.fixtures';

describe('PageDashboardService', () => {
  let repo: FakeRepo;
  let domains: FakeDomains;
  let svc: PageDashboardService;
  const names = () => new Map([...repo.rows.values()].map((r) => [r.id, r.name]));
  const hostsOf = async (pageId: string) =>
    ((await domains.listForPages([pageId])).get(pageId) ?? []).map((d) => d.host).sort();
  const seed = (id: string, slug: string, domainIds: string[], over: Partial<PageDetailBase> = {}) => {
    repo.rows.set(id, detail({ id, slug, name: id, ...over }));
    domains.write(id, slug, domainIds);
  };

  beforeEach(() => {
    repo = new FakeRepo();
    domains = new FakeDomains(names);
    repo.domains = domains;
    svc = new PageDashboardService({ pages: repo, pageDomains: domains });
  });

  it('lists with pagination metadata, bindings and domains', async () => {
    seed('p1', 'a', ['d1', 'd2']);
    seed('p2', 'b', []);
    repo.bindings = [{ pageId: 'p1', funnelId: 'f1', funnelName: 'Main' }];
    const res = await svc.list({ page: 1, perPage: 20 });
    expect(res.total).toBe(2);
    expect(res.totalPages).toBe(1);
    expect(res.bindings).toHaveLength(1);
    expect(res.items.find((i) => i.id === 'p1')!.domains.map((d) => d.host)).toEqual(['a.com', 'b.com']);
    expect(res.items.find((i) => i.id === 'p2')!.domains).toEqual([]);
  });

  it('get returns the page with its domains', async () => {
    seed('p1', 'a', ['d2']);
    const row = await svc.get('p1');
    expect(row.domains.map((d) => d.host)).toEqual(['b.com']);
  });

  it('rejects create with missing fields', async () => {
    await expect(svc.create({ name: '', slug: 's', type: 'custom' })).rejects.toBeInstanceOf(PageDashboardError);
    await expect(svc.create({ name: 'n', slug: '', type: 'custom' })).rejects.toBeInstanceOf(PageDashboardError);
  });

  it('rejects names and slugs over the length limit on create and update', async () => {
    const long = 'x'.repeat(101);
    await expect(svc.create({ name: long, slug: 's', type: 'custom' })).rejects.toMatchObject({ status: 400 });
    await expect(svc.create({ name: 'n', slug: long, type: 'custom' })).rejects.toMatchObject({ status: 400 });
    seed('p1', 'home', ['d1']);
    await expect(svc.update('p1', { name: long })).rejects.toMatchObject({ status: 400 });
    await expect(svc.update('p1', { slug: long })).rejects.toMatchObject({ status: 400 });
    expect(repo.updateCalls).toBe(0);
    await expect(svc.create({ name: 'x'.repeat(100), slug: 'y'.repeat(100), type: 'custom' })).resolves.toBeDefined();
  });

  it('copy of a page with a maximum-length name and slug stays within the limits', async () => {
    seed('p1', 'y'.repeat(100), ['d1'], { name: 'x'.repeat(100) });
    const copy = await svc.copy({ sourcePageId: 'p1' });
    expect(copy.name.length).toBeLessThanOrEqual(100);
    expect(copy.slug.length).toBeLessThanOrEqual(100);
  });

  it('create passes settings and planContent to the repository', async () => {
    await svc.create({ name: 'New', slug: 'new', type: 'checkout', settings: { s: 1 }, planContent: { p: 1 } });
    expect(repo.lastCreateInput?.settings).toEqual({ s: 1 });
    expect(repo.lastCreateInput?.planContent).toEqual({ p: 1 });
  });

  it('create without domainIds attaches the primary domain', async () => {
    const row = await svc.create({ name: 'New', slug: 'new', type: 'checkout', editorType: 'HTML' });
    expect(repo.lastCreateDomainIds).toEqual(['d1']);
    expect(row.editorType).toBe('HTML');
    expect(row.domains.map((d) => d.host)).toEqual(['a.com']);
  });

  it('refuses to create or copy a page while the tenant has no domain', async () => {
    seed('p1', 'a', []);
    domains.primary = null;
    domains.noDomains = true;
    await expect(svc.create({ name: 'New', slug: 'new', type: 'custom' })).rejects.toMatchObject({ status: 409 });
    await expect(svc.create({ name: 'New', slug: 'new', type: 'custom', domainIds: [] })).rejects.toMatchObject({ status: 409 });
    await expect(svc.copy({ sourcePageId: 'p1' })).rejects.toMatchObject({ status: 409 });
    expect(repo.lastCreateDomainIds).toBeUndefined();
  });

  it('create without domainIds attaches none when domains exist but none is primary', async () => {
    domains.primary = null;
    const row = await svc.create({ name: 'New', slug: 'new', type: 'custom' });
    expect(repo.lastCreateDomainIds).toEqual([]);
    expect(row.domains).toEqual([]);
  });

  it('create with domainIds [] attaches none', async () => {
    const row = await svc.create({ name: 'New', slug: 'new', type: 'custom', domainIds: [] });
    expect(repo.lastCreateDomainIds).toEqual([]);
    expect(row.domains).toEqual([]);
  });

  it('create rejects a slug used on one of the chosen domains with the exact copy', async () => {
    seed('p1', 'dup', ['d2'], { name: 'Contact' });
    await expect(svc.create({ name: 'n', slug: 'dup', type: 'custom', domainIds: ['d1', 'd2'] })).rejects.toMatchObject({
      status: 400,
      message: 'Slug "dup" is already used on b.com by page "Contact"',
    });
    expect(repo.rows.size).toBe(1);
  });

  it('create allows the same slug on a different domain', async () => {
    seed('p1', 'contact-us', ['d2']);
    const row = await svc.create({ name: 'n', slug: 'contact-us', type: 'custom', domainIds: ['d1'] });
    expect(row.slug).toBe('contact-us');
    expect(row.domains.map((d) => d.host)).toEqual(['a.com']);
  });

  it('create maps a repository unique violation to the slug-conflict copy', async () => {
    seed('p1', 'race', ['d1'], { name: 'Winner' });
    const real = domains.findSlugConflicts.bind(domains);
    let calls = 0;
    domains.findSlugConflicts = async (...args) => (calls++ === 0 ? [] : real(...args));
    await expect(svc.create({ name: 'n', slug: 'race', type: 'custom', domainIds: ['d1'] })).rejects.toMatchObject({
      status: 400,
      message: 'Slug "race" is already used on a.com by page "Winner"',
    });
  });

  it('update with a new slug that conflicts on one of two domains fails and changes nothing', async () => {
    seed('p1', 'home', ['d1', 'd2']);
    seed('p2', 'taken', ['d2'], { name: 'Taken page' });
    await expect(svc.update('p1', { slug: 'taken' })).rejects.toMatchObject({
      status: 400,
      message: 'Slug "taken" is already used on b.com by page "Taken page"',
    });
    expect(repo.updateCalls).toBe(0);
    expect(domains.links.filter((l) => l.pageId === 'p1').map((l) => l.slug)).toEqual(['home', 'home']);
  });

  it('update allows a slug used only on a domain the page is not on', async () => {
    seed('p1', 'home', ['d1']);
    seed('p2', 'taken', ['d2']);
    const row = await svc.update('p1', { slug: 'taken' });
    expect(row.slug).toBe('taken');
  });

  it('update checks the new slug against the new domain set', async () => {
    seed('p1', 'home', ['d1']);
    seed('p2', 'home', ['d2'], { name: 'B home' });
    await expect(svc.update('p1', { domainIds: ['d1', 'd2'] })).rejects.toMatchObject({
      status: 400,
      message: 'Slug "home" is already used on b.com by page "B home"',
    });
    expect(repo.updateCalls).toBe(0);
  });

  it('update rejects dropping a domain a funnel post-checkout rule needs', async () => {
    seed('co', 'checkout', ['d1', 'd2'], { name: 'Checkout', type: 'CHECKOUT' });
    seed('up', 'upsell', ['d1', 'd2'], { name: 'Upsell', type: 'UPSELL' });
    domains.pageTypes.set('co', 'CHECKOUT').set('up', 'UPSELL');
    domains.funnels = [{ funnelName: 'Main', pageIds: ['co', 'up'] }];
    await expect(svc.update('up', { domainIds: ['d1'] })).rejects.toMatchObject({
      status: 400,
      message: 'Funnel "Main": Step "Upsell" must be on every domain of checkout "Checkout"; missing: b.com',
    });
    expect(repo.updateCalls).toBe(0);
  });

  it('update rejects adding a checkout domain the upsell is not on', async () => {
    seed('co', 'checkout', ['d1'], { name: 'Checkout', type: 'CHECKOUT' });
    seed('up', 'upsell', ['d1'], { name: 'Upsell', type: 'UPSELL' });
    domains.pageTypes.set('co', 'CHECKOUT').set('up', 'UPSELL');
    domains.funnels = [{ funnelName: 'Main', pageIds: ['co', 'up'] }];
    await expect(svc.update('co', { domainIds: ['d1', 'd3'] })).rejects.toMatchObject({
      status: 400,
      message: 'Funnel "Main": Step "Upsell" must be on every domain of checkout "Checkout"; missing: c.com',
    });
  });

  it('update does not block on a violation that already existed and did not grow', async () => {
    seed('co', 'checkout', ['d1', 'd2'], { name: 'Checkout', type: 'CHECKOUT' });
    seed('up', 'upsell', ['d1'], { name: 'Upsell', type: 'UPSELL' });
    domains.pageTypes.set('co', 'CHECKOUT').set('up', 'UPSELL');
    domains.funnels = [{ funnelName: 'Main', pageIds: ['co', 'up'] }];
    await svc.update('up', { domainIds: ['d1', 'd3'] });
    expect(await hostsOf('up')).toEqual(['a.com', 'c.com']);
  });

  it('update with a slug change invalidates the old and new slug on every host', async () => {
    seed('p1', 'home', ['d1', 'd2']);
    await svc.update('p1', { slug: 'start' });
    expect(repo.invalidated).toEqual([
      { pageId: 'p1', slug: 'home', hosts: ['a.com', 'b.com'] },
      { pageId: 'p1', slug: 'start', hosts: ['a.com', 'b.com'] },
    ]);
    expect(repo.tenantInvalidations).toBe(1);
  });

  it('update with a domain change invalidates every old and new host and the tenant storefront caches', async () => {
    seed('p1', 'home', ['d1', 'd2']);
    const row = await svc.update('p1', { domainIds: ['d2', 'd3'] });
    expect(row.domains.map((d) => d.host).sort()).toEqual(['b.com', 'c.com']);
    expect(repo.invalidated).toEqual([{ pageId: 'p1', slug: 'home', hosts: ['a.com', 'b.com', 'c.com'] }]);
    expect(repo.tenantInvalidations).toBe(1);
  });

  it('update without slug or domain change invalidates the current hosts only', async () => {
    seed('p1', 'home', ['d1']);
    const row = await svc.update('p1', { name: 'Renamed', status: 'PUBLISHED' });
    expect(row.name).toBe('Renamed');
    expect(row.status).toBe('PUBLISHED');
    expect(repo.invalidated).toEqual([{ pageId: 'p1', slug: 'home', hosts: ['a.com'] }]);
    expect(repo.tenantInvalidations).toBe(0);
  });

  it('404s update when missing', async () => {
    await expect(svc.update('nope', { name: 'x' })).rejects.toMatchObject({ status: 404 });
  });

  it('copies to a new page on the source domains', async () => {
    seed('src', 'src', ['d1', 'd2']);
    const row = await svc.copy({ sourcePageId: 'src', name: 'Clone', slug: 'clone' });
    expect(row.slug).toBe('clone');
    expect(row.domains.map((d) => d.host).sort()).toEqual(['a.com', 'b.com']);
  });

  it('defaults the copy name and picks a -copy slug free on every source domain', async () => {
    seed('src', 'home', ['d1', 'd2'], { name: 'Home' });
    seed('c1', 'home-copy', ['d2']);
    seed('c2', 'home-copy-2', ['d1']);
    seed('c3', 'home-copy-3', ['d3']);
    const row = await svc.copy({ sourcePageId: 'src' });
    expect(row.name).toBe('Home (Copy)');
    expect(row.slug).toBe('home-copy-3');
  });

  it('rejects an explicit copy slug that is taken on a source domain', async () => {
    seed('src', 'src', ['d1'], { name: 'Source' });
    await expect(svc.copy({ sourcePageId: 'src', slug: 'src' })).rejects.toMatchObject({
      status: 400,
      message: 'Slug "src" is already used on a.com by page "Source"',
    });
  });

  it('copies onto an existing target and invalidates its hosts', async () => {
    seed('src', 'src', ['d1'], { editorType: 'GRAPESJS' });
    seed('tgt', 'tgt', ['d2']);
    const row = await svc.copy({ sourcePageId: 'src', targetPageId: 'tgt' });
    expect(row.editorType).toBe('GRAPESJS');
    expect(repo.invalidated).toEqual([{ pageId: 'tgt', slug: 'tgt', hosts: ['b.com'] }]);
  });

  it('404s copy when source missing', async () => {
    await expect(svc.copy({ sourcePageId: 'nope' })).rejects.toMatchObject({ status: 404 });
  });

  it('deletes a page and invalidates its hosts', async () => {
    seed('p1', 'home', ['d1', 'd2']);
    await svc.delete('p1');
    expect(repo.rows.has('p1')).toBe(false);
    expect(repo.invalidated).toEqual([{ pageId: 'p1', slug: 'home', hosts: ['a.com', 'b.com'] }]);
  });

  it('404s delete when missing', async () => {
    await expect(svc.delete('nope')).rejects.toMatchObject({ status: 404 });
  });

  it('attachToDomain reports conflicts per page and invalidates storefront caches', async () => {
    seed('p1', 'a', []);
    seed('p2', 'b', []);
    const res = await svc.attachToDomain('d2', ['p1', 'p2']);
    expect(res).toEqual({ attached: ['p2'], conflicts: [{ pageId: 'p1', slug: 'x', pageName: 'Other' }] });
    expect(domains.attachCalls).toEqual([{ domainId: 'd2', pageIds: ['p1', 'p2'] }]);
    expect(repo.tenantInvalidations).toBe(1);
  });

  describe('funnel URLs', () => {
    beforeEach(() => {
      domains.funnelUrls = [{ domainId: 'd1', path: 'sale', funnelName: 'Summer' }];
    });
    const taken = { status: 400, message: 'Slug "sale" is already used on a.com as the URL of funnel "Summer"' };

    it('blocks creating, renaming, attaching or copying a page onto one', async () => {
      await expect(svc.create({ name: 'P', slug: 'sale', type: 'custom', domainIds: ['d1'] })).rejects.toMatchObject(taken);
      seed('p1', 'home', ['d1']);
      seed('p2', 'sale', ['d2']);
      await expect(svc.update('p1', { slug: 'sale' })).rejects.toMatchObject(taken);
      await expect(svc.update('p2', { domainIds: ['d1', 'd2'] })).rejects.toMatchObject(taken);
      await expect(svc.copy({ sourcePageId: 'p1', slug: 'sale' })).rejects.toMatchObject(taken);
      await expect(svc.create({ name: 'P', slug: 'sale', type: 'custom', domainIds: ['d3'] })).resolves.toBeTruthy();
    });

    it('refuses to detach a checkout that opens the funnel from the URL domain', async () => {
      seed('co', 'checkout', ['d1', 'd2'], { name: 'Checkout', type: 'CHECKOUT' });
      domains.pageTypes.set('co', 'CHECKOUT');
      domains.funnels = [{ funnelName: 'Summer', pageIds: ['co'], urlDomain: { id: 'd1', host: 'a.com' } }];
      const refused = { status: 400, message: expect.stringContaining('Funnel "Summer": The funnel URL is on a.com') };
      await expect(svc.update('co', { domainIds: ['d2'] })).rejects.toMatchObject(refused);
      await expect(svc.detachFromDomain('d1', ['co'])).rejects.toMatchObject(refused);
      await svc.update('co', { domainIds: ['d1'] });
    });

    it('drops cached lookups when a page is deleted', async () => {
      seed('p1', 'home', ['d1']);
      await svc.delete('p1');
      expect(repo.tenantInvalidations).toBe(1);
    });
  });

  describe('attachToDomain post-checkout coverage', () => {
    beforeEach(() => {
      domains.realAttach = true;
      seed('co', 'checkout', ['d1'], { name: 'Checkout', type: 'CHECKOUT' });
      seed('up', 'upsell', ['d1'], { name: 'Upsell', type: 'UPSELL' });
      domains.pageTypes.set('co', 'CHECKOUT').set('up', 'UPSELL');
      domains.funnels = [{ funnelName: 'Main', pageIds: ['co', 'up'] }];
    });

    it('rejects and rolls back when the upsell is skipped for a slug conflict but the checkout lands', async () => {
      seed('other', 'upsell', ['d2'], { name: 'Other upsell' });
      await expect(svc.attachToDomain('d2', ['co', 'up'])).rejects.toMatchObject({
        status: 400,
        message: 'Funnel "Main": Step "Upsell" must be on every domain of checkout "Checkout"; missing: b.com',
      });
      expect(await hostsOf('co')).toEqual(['a.com']);
      expect(await hostsOf('up')).toEqual(['a.com']);
      expect(domains.detachCalls).toEqual([{ domainId: 'd2', pageIds: ['co'] }]);
      expect(repo.tenantInvalidations).toBe(1);
    });

    it('accepts when checkout and upsell both land', async () => {
      const res = await svc.attachToDomain('d2', ['co', 'up']);
      expect(res).toEqual({ attached: ['co', 'up'], conflicts: [] });
      expect(await hostsOf('co')).toEqual(['a.com', 'b.com']);
      expect(domains.detachCalls).toEqual([]);
    });

    it('accepts when only the checkout conflicts, since nothing it requires changes', async () => {
      seed('other', 'checkout', ['d2'], { name: 'Other checkout' });
      const res = await svc.attachToDomain('d2', ['co', 'up']);
      expect(res).toEqual({ attached: ['up'], conflicts: [{ pageId: 'co', slug: 'checkout', pageName: 'Other checkout' }] });
      expect(await hostsOf('up')).toEqual(['a.com', 'b.com']);
    });

    it('does not roll back pages that were already on the domain', async () => {
      domains.write('up', 'upsell', ['d1', 'd2']);
      seed('co2', 'checkout2', ['d1'], { name: 'Checkout 2', type: 'CHECKOUT' });
      domains.pageTypes.set('co2', 'CHECKOUT');
      domains.funnels = [{ funnelName: 'Main', pageIds: ['co', 'co2', 'up'] }];
      seed('ty', 'thanks', ['d1'], { name: 'Thanks', type: 'THANKYOU' });
      domains.pageTypes.set('ty', 'THANKYOU');
      domains.funnels[0].pageIds.push('ty');
      await expect(svc.attachToDomain('d2', ['co', 'up'])).rejects.toMatchObject({ status: 400 });
      expect(domains.detachCalls).toEqual([{ domainId: 'd2', pageIds: ['co'] }]);
      expect(await hostsOf('up')).toEqual(['a.com', 'b.com']);
    });
  });

  it('update maps a PageSlugConflictError from the repository to the exact copy', async () => {
    seed('p1', 'home', ['d1']);
    seed('p2', 'taken', ['d1'], { name: 'Taken page' });
    const real = domains.findSlugConflicts.bind(domains);
    let calls = 0;
    domains.findSlugConflicts = async (...args) => (calls++ === 0 ? [] : real(...args));
    await expect(svc.update('p1', { slug: 'taken' })).rejects.toMatchObject({
      status: 400,
      message: 'Slug "taken" is already used on a.com by page "Taken page"',
    });
    expect(repo.rows.get('p1')!.slug).toBe('home');
  });

  it('attachToDomain 404s an unknown domain', async () => {
    await expect(svc.attachToDomain('nope', ['p1'])).rejects.toMatchObject({ status: 404 });
    expect(domains.attachCalls).toEqual([]);
  });

  it('detachFromDomain detaches and invalidates storefront caches', async () => {
    seed('p1', 'a', ['d1', 'd2']);
    await svc.detachFromDomain('d2', ['p1']);
    expect(domains.detachCalls).toEqual([{ domainId: 'd2', pageIds: ['p1'] }]);
    expect(await hostsOf('p1')).toEqual(['a.com']);
    expect(repo.tenantInvalidations).toBe(1);
  });

  it('detachFromDomain rejects breaking a funnel post-checkout rule', async () => {
    seed('co', 'checkout', ['d1', 'd2'], { name: 'Checkout', type: 'CHECKOUT' });
    seed('ty', 'thanks', ['d1', 'd2'], { name: 'Thanks', type: 'THANKYOU' });
    domains.pageTypes.set('co', 'CHECKOUT').set('ty', 'THANKYOU');
    domains.funnels = [{ funnelName: 'Main', pageIds: ['co', 'ty'] }];
    await expect(svc.detachFromDomain('d2', ['ty'])).rejects.toMatchObject({
      status: 400,
      message: 'Funnel "Main": Step "Thanks" must be on every domain of checkout "Checkout"; missing: b.com',
    });
    expect(domains.detachCalls).toEqual([]);
  });

  it('detachFromDomain allows detaching checkout and its steps together', async () => {
    seed('co', 'checkout', ['d1', 'd2'], { name: 'Checkout', type: 'CHECKOUT' });
    seed('ty', 'thanks', ['d1', 'd2'], { name: 'Thanks', type: 'THANKYOU' });
    domains.pageTypes.set('co', 'CHECKOUT').set('ty', 'THANKYOU');
    domains.funnels = [{ funnelName: 'Main', pageIds: ['co', 'ty'] }];
    await svc.detachFromDomain('d2', ['co', 'ty']);
    expect(domains.detachCalls).toHaveLength(1);
  });

  it('listDomains returns domains with page counts', async () => {
    seed('p1', 'a', ['d1']);
    const list = await svc.listDomains();
    expect(list.find((d) => d.id === 'd1')).toEqual({ id: 'd1', host: 'a.com', isPrimary: true, pageCount: 1 });
  });
});
