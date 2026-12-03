import { describe, it, expect, beforeEach, vi } from 'vitest';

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
import { PageDashboardService, type ExperimentArmCoveragePort } from './page-dashboard-service';
import { detail, FakeDomains, FakeRepo } from './page-dashboard-service.fixtures';

describe('PageDashboardService cache invalidation and experiment arm coverage', () => {
  let repo: FakeRepo;
  let domains: FakeDomains;
  let armCoverage: ExperimentArmCoveragePort & { violationAfter: ReturnType<typeof vi.fn> };
  let svc: PageDashboardService;
  const names = () => new Map([...repo.rows.values()].map((r) => [r.id, r.name]));
  const seed = (id: string, slug: string, domainIds: string[]) => {
    repo.rows.set(id, detail({ id, slug, name: id }));
    domains.write(id, slug, domainIds);
  };
  const ARM_MESSAGE = 'Variant page "LP B" must be on every domain of the entry page; missing: b.com';

  beforeEach(() => {
    repo = new FakeRepo();
    domains = new FakeDomains(names);
    repo.domains = domains;
    armCoverage = { violationAfter: vi.fn().mockResolvedValue(null) };
    svc = new PageDashboardService({ pages: repo, pageDomains: domains, armCoverage });
  });

  it('create as PUBLISHED invalidates the host and miss keys of its domains', async () => {
    await svc.create({ name: 'New', slug: 'new', type: 'custom', status: 'PUBLISHED', domainIds: ['d1', 'd2'] });
    expect(repo.invalidated).toEqual([{ pageId: 'new-new', slug: 'new', hosts: ['a.com', 'b.com'] }]);
  });

  it('create as DRAFT does not touch storefront caches', async () => {
    await svc.create({ name: 'New', slug: 'new', type: 'custom', domainIds: ['d1'] });
    expect(repo.invalidated).toEqual([]);
  });

  it('create without domainIds uses the default domain from the port', async () => {
    domains.primary = 'd3';
    const row = await svc.create({ name: 'New', slug: 'new', type: 'custom' });
    expect(row.domains.map((d) => d.host)).toEqual(['c.com']);
  });

  it('a slug change drops the tenant funnel-context and redirect caches', async () => {
    seed('p1', 'home', ['d1']);
    await svc.update('p1', { slug: 'start' });
    expect(repo.tenantInvalidations).toBe(1);
  });

  it('update rejects a domain change that leaves an arm variant uncovered', async () => {
    seed('p1', 'lp-b', ['d1', 'd2']);
    armCoverage.violationAfter.mockResolvedValue(ARM_MESSAGE);
    await expect(svc.update('p1', { domainIds: ['d1'] })).rejects.toMatchObject({ status: 400, message: ARM_MESSAGE });
    const [before, after] = armCoverage.violationAfter.mock.calls[0] as Array<Map<string, Array<{ id: string }>>>;
    expect(before.get('p1')!.map((d) => d.id)).toEqual(['d1', 'd2']);
    expect(after.get('p1')!.map((d) => d.id)).toEqual(['d1']);
    expect(repo.updateCalls).toBe(0);
  });

  it('update without a domain change skips the arm check', async () => {
    seed('p1', 'lp-b', ['d1']);
    await svc.update('p1', { name: 'Renamed' });
    expect(armCoverage.violationAfter).not.toHaveBeenCalled();
  });

  it('detachFromDomain rejects before detaching when an arm loses coverage', async () => {
    seed('p1', 'lp-b', ['d1', 'd2']);
    armCoverage.violationAfter.mockResolvedValue(ARM_MESSAGE);
    await expect(svc.detachFromDomain('d2', ['p1'])).rejects.toMatchObject({ status: 400, message: ARM_MESSAGE });
    expect(domains.detachCalls).toEqual([]);
  });

  it('attachToDomain rolls back the attached pages when an arm loses coverage', async () => {
    domains.realAttach = true;
    seed('lp', 'lp', ['d1']);
    armCoverage.violationAfter.mockResolvedValue(ARM_MESSAGE);
    await expect(svc.attachToDomain('d2', ['lp'])).rejects.toMatchObject({ status: 400, message: ARM_MESSAGE });
    const [before, after] = armCoverage.violationAfter.mock.calls[0] as Array<Map<string, Array<{ id: string }>>>;
    expect(before.get('lp')!.map((d) => d.id)).toEqual(['d1']);
    expect(after.get('lp')!.map((d) => d.id)).toEqual(['d1', 'd2']);
    expect(domains.detachCalls).toEqual([{ domainId: 'd2', pageIds: ['lp'] }]);
    expect(domains.links.filter((l) => l.pageId === 'lp').map((l) => l.domainId)).toEqual(['d1']);
  });
});
