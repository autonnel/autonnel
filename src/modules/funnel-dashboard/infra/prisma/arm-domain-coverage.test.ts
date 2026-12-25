import { describe, it, expect, vi } from 'vitest';
import { PrismaArmDomainCoverage } from './arm-domain-coverage';

function makeDb(experiments: unknown[] = [], liveHosts: Record<string, string[]> = {}) {
  const funnels: Record<string, unknown> = {
    f1: [{ stepSlug: 'co', pageId: 'checkout' }, { stepSlug: 'lp', pageId: 'landing' }],
  };
  const pages: Record<string, { name: string; type: string; hosts: string[] }> = {
    landing: { name: 'Landing', type: 'LANDING', hosts: ['a.com', 'b.com'] },
    checkout: { name: 'Checkout', type: 'CHECKOUT', hosts: ['a.com'] },
    v1: { name: 'Variant LP', type: 'LANDING', hosts: ['a.com'] },
    v2: { name: 'Variant Full', type: 'LANDING', hosts: ['a.com', 'b.com'] },
  };
  for (const [id, hosts] of Object.entries(liveHosts)) pages[id] = { ...pages[id], hosts };
  return {
    experiment: { findMany: vi.fn(() => Promise.resolve(experiments)) },
    funnel: { findFirst: vi.fn(({ where }: { where: { id: string } }) => Promise.resolve({ steps: funnels[where.id] })) },
    page: {
      findMany: vi.fn(({ where }: { where: { id: { in: string[] } } }) =>
        Promise.resolve(where.id.in.map((id) => ({ id, type: pages[id].type })))),
      findFirst: vi.fn(({ where }: { where: { id: string } }) =>
        Promise.resolve({
          name: pages[where.id].name,
          domains: pages[where.id].hosts.map((h) => ({ domain: { id: h, host: h } })),
        })),
    },
  };
}

describe('PrismaArmDomainCoverage', () => {
  it('uses the workflow-first step as entry and reports missing hosts', async () => {
    const sut = new PrismaArmDomainCoverage(makeDb() as never);
    expect(await sut.missingHostsForArm('f1', { targetPageId: 'v1' })).toEqual({ pageName: 'Variant LP', missing: ['b.com'] });
  });

  it('returns null when the variant covers the entry page domains', async () => {
    const sut = new PrismaArmDomainCoverage(makeDb() as never);
    expect(await sut.missingHostsForArm('f1', { targetPageId: 'v2' })).toBeNull();
  });

  it('counts the funnel URL domain as one the variant must cover', async () => {
    const db = makeDb([{ funnelId: 'f1', status: 'running', winnerArmId: null, arms: [{ id: 'a1', targetPageId: 'v2', targetFunnelId: null }] }]);
    db.funnel.findFirst.mockResolvedValue({
      steps: [{ stepSlug: 'lp', pageId: 'landing' }], urlPath: 'sale', urlDomain: { id: 'c.com', host: 'c.com' },
    } as never);
    const sut = new PrismaArmDomainCoverage(db as never);
    expect(await sut.missingHostsForArm('f1', { targetPageId: 'v2' })).toEqual({ pageName: 'Variant Full', missing: ['c.com'] });
    expect(await sut.gapForFunnelUrl('f1', { id: 'c.com', host: 'c.com' })).toEqual({ pageName: 'Variant Full', missing: ['c.com'] });
    expect(await sut.gapForFunnelUrl('f1', { id: 'a.com', host: 'a.com' })).toBeNull();
  });

  describe('gapAfterPageDomainChange', () => {
    const running = (arms: unknown[], over: Record<string, unknown> = {}) => [
      { funnelId: 'f1', status: 'running', winnerArmId: null, arms, ...over },
    ];
    const a = { id: 'a.com', host: 'a.com' };
    const b = { id: 'b.com', host: 'b.com' };

    it('rejects detaching a domain from a variant the entry page is on', async () => {
      const sut = new PrismaArmDomainCoverage(makeDb(running([{ id: 'arm', targetPageId: 'v2', targetFunnelId: null }])) as never);
      expect(await sut.gapAfterPageDomainChange(new Map([['v2', [a, b]]]), new Map([['v2', [a]]]))).toEqual({
        pageName: 'Variant Full',
        missing: ['b.com'],
      });
    });

    it('rejects adding a domain to the entry page that a variant lacks', async () => {
      const sut = new PrismaArmDomainCoverage(makeDb(running([{ id: 'arm', targetPageId: 'v2', targetFunnelId: null }])) as never);
      const c = { id: 'c.com', host: 'c.com' };
      expect(await sut.gapAfterPageDomainChange(new Map([['landing', [a, b]]]), new Map([['landing', [a, b, c]]]))).toEqual({
        pageName: 'Variant Full',
        missing: ['c.com'],
      });
    });

    it('reports the gap when the attach rows are already written (before comes from the snapshot)', async () => {
      const db = makeDb(running([{ id: 'arm', targetPageId: 'v2', targetFunnelId: null }]), { landing: ['a.com', 'b.com', 'c.com'] });
      const sut = new PrismaArmDomainCoverage(db as never);
      const c = { id: 'c.com', host: 'c.com' };
      expect(await sut.gapAfterPageDomainChange(new Map([['landing', [a, b]]]), new Map([['landing', [a, b, c]]]))).toEqual({
        pageName: 'Variant Full',
        missing: ['c.com'],
      });
    });

    it('ignores gaps that already existed and unrelated pages', async () => {
      const sut = new PrismaArmDomainCoverage(makeDb(running([{ id: 'arm', targetPageId: 'v1', targetFunnelId: null }])) as never);
      expect(await sut.gapAfterPageDomainChange(new Map([['v1', [a]]]), new Map([['v1', [a]]]))).toBeNull();
      expect(await sut.gapAfterPageDomainChange(new Map([['checkout', [a, b]]]), new Map([['checkout', [a]]]))).toBeNull();
    });

    it('only checks the winner arm of a concluded experiment', async () => {
      const arms = [{ id: 'arm', targetPageId: 'v2', targetFunnelId: null }];
      const sut = new PrismaArmDomainCoverage(makeDb(running(arms, { status: 'concluded', winnerArmId: 'other' })) as never);
      expect(await sut.gapAfterPageDomainChange(new Map([['v2', [a, b]]]), new Map([['v2', [a]]]))).toBeNull();
    });
  });
});
