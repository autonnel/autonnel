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
import { PageDashboardService, type PageDetailBase } from './page-dashboard-service';
import { detail, FakeDomains, FakeRepo } from './page-dashboard-service.fixtures';

describe('PageDashboardService default domain', () => {
  let repo: FakeRepo;
  let domains: FakeDomains;
  let svc: PageDashboardService;
  const names = () => new Map([...repo.rows.values()].map((r) => [r.id, r.name]));
  const seed = (id: string, slug: string, domainIds: string[], defaultId?: string, over: Partial<PageDetailBase> = {}) => {
    repo.rows.set(id, detail({ id, slug, name: id, ...over }));
    domains.write(id, slug, domainIds, defaultId);
  };
  const INVALID = { status: 400, message: 'Default domain must be one of the page domains' };

  beforeEach(() => {
    repo = new FakeRepo();
    domains = new FakeDomains(names);
    repo.domains = domains;
    svc = new PageDashboardService({ pages: repo, pageDomains: domains });
  });

  it('create without defaultDomainId marks the tenant primary', async () => {
    const row = await svc.create({ name: 'n', slug: 'n', type: 'custom', domainIds: ['d2', 'd1', 'd3'] });
    expect(repo.lastDefaultDomainId).toBe('d1');
    expect(row.domains.filter((d) => d.isDefault).map((d) => d.id)).toEqual(['d1']);
  });

  it('create without the primary marks the earliest attached', async () => {
    await svc.create({ name: 'n', slug: 'n', type: 'custom', domainIds: ['d3', 'd2'] });
    expect(['d2', 'd3']).toContain(repo.lastDefaultDomainId);
    expect(domains.defaultCount('new-n')).toBe(1);
  });

  it('create with an explicit default marks it', async () => {
    const row = await svc.create({ name: 'n', slug: 'n', type: 'custom', domainIds: ['d1', 'd2'], defaultDomainId: 'd2' });
    expect(repo.lastDefaultDomainId).toBe('d2');
    expect(row.domains.find((d) => d.isDefault)?.id).toBe('d2');
    expect(domains.defaultCount(row.id)).toBe(1);
  });

  it('create rejects a default outside the domain set', async () => {
    await expect(svc.create({ name: 'n', slug: 'n', type: 'custom', domainIds: ['d1'], defaultDomainId: 'd2' })).rejects.toMatchObject(INVALID);
    await expect(svc.create({ name: 'n', slug: 'n', type: 'custom', domainIds: [], defaultDomainId: 'd1' })).rejects.toMatchObject(INVALID);
    expect(repo.rows.size).toBe(0);
  });

  it('create with no domains passes no default', async () => {
    domains.primary = null;
    const row = await svc.create({ name: 'n', slug: 'n', type: 'custom' });
    expect(repo.lastDefaultDomainId ?? null).toBeNull();
    expect(row.domains).toEqual([]);
  });

  it('update removing the default re-picks the primary', async () => {
    seed('p1', 'home', ['d1', 'd2'], 'd2');
    expect(domains.defaultOf('p1')).toBe('d2');
    const row = await svc.update('p1', { domainIds: ['d1', 'd3'] });
    expect(repo.lastDefaultDomainId).toBe('d1');
    expect(row.domains.filter((d) => d.isDefault).map((d) => d.id)).toEqual(['d1']);
  });

  it('update keeping the default keeps it', async () => {
    seed('p1', 'home', ['d1', 'd2'], 'd2');
    await svc.update('p1', { domainIds: ['d2', 'd3'] });
    expect(domains.defaultOf('p1')).toBe('d2');
    expect(domains.defaultCount('p1')).toBe(1);
  });

  it('update changes only the default and drops tenant caches', async () => {
    seed('p1', 'home', ['d1', 'd2']);
    const row = await svc.update('p1', { defaultDomainId: 'd2' });
    expect(repo.lastDefaultDomainId).toBe('d2');
    expect(row.domains.find((d) => d.isDefault)?.id).toBe('d2');
    expect(repo.tenantInvalidations).toBe(1);
  });

  it('update with the same default does not drop tenant caches', async () => {
    seed('p1', 'home', ['d1', 'd2']);
    await svc.update('p1', { name: 'x', defaultDomainId: 'd1' });
    expect(repo.tenantInvalidations).toBe(0);
  });

  it('update rejects a default outside the resulting domain set', async () => {
    seed('p1', 'home', ['d1', 'd2']);
    await expect(svc.update('p1', { defaultDomainId: 'd3' })).rejects.toMatchObject(INVALID);
    await expect(svc.update('p1', { domainIds: ['d1'], defaultDomainId: 'd2' })).rejects.toMatchObject(INVALID);
    expect(repo.updateCalls).toBe(0);
    expect(domains.defaultOf('p1')).toBe('d1');
  });

  it('update sets a default with the new domain set in one call', async () => {
    seed('p1', 'home', ['d1']);
    await svc.update('p1', { domainIds: ['d1', 'd3'], defaultDomainId: 'd3' });
    expect(domains.defaultOf('p1')).toBe('d3');
  });

  it('update heals a page that has domains but no default', async () => {
    seed('p1', 'home', ['d2', 'd3']);
    for (const l of domains.links) l.isDefault = false;
    await svc.update('p1', { name: 'x' });
    expect(repo.lastDefaultDomainId).toBe('d2');
    expect(repo.tenantInvalidations).toBe(1);
  });

  it('detachFromDomain of the default leaves a new default', async () => {
    seed('p1', 'home', ['d1', 'd2', 'd3'], 'd2');
    await svc.detachFromDomain('d2', ['p1']);
    expect(domains.defaultOf('p1')).toBe('d1');
    expect(domains.defaultCount('p1')).toBe(1);
  });

  it('attachToDomain to a page without domains makes that domain the default', async () => {
    domains.realAttach = true;
    seed('p1', 'home', []);
    await svc.attachToDomain('d2', ['p1']);
    expect(domains.defaultOf('p1')).toBe('d2');
  });

  it('attachToDomain keeps an existing default', async () => {
    domains.realAttach = true;
    seed('p1', 'home', ['d3']);
    await svc.attachToDomain('d1', ['p1']);
    expect(domains.defaultOf('p1')).toBe('d3');
  });

  it('copy keeps the source default', async () => {
    seed('src', 'src', ['d1', 'd2'], 'd2');
    const row = await svc.copy({ sourcePageId: 'src', slug: 'clone' });
    expect(repo.lastDefaultDomainId).toBe('d2');
    expect(row.domains.find((d) => d.isDefault)?.id).toBe('d2');
  });
});
