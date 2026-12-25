import { describe, it, expect, vi } from 'vitest';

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
import { FunnelComposingService } from './funnel-composing-service';
import { Funnel, FunnelStepError } from '../domain/funnel';

describe('FunnelComposingService', () => {
  it('adds a step to the funnel and publishes events', async () => {
    const funnel = Funnel.create({ id: 'f1', name: 'F' });
    const funnels = { load: vi.fn().mockResolvedValue(funnel), save: vi.fn(), lastPublishedVersion: vi.fn() };
    const pages = { exists: vi.fn().mockResolvedValue(true) };
    const events = { publish: vi.fn() };
    const sut = new FunnelComposingService({ funnels, pages, events });

    await sut.addStep({ funnelId: 'f1', stepSlug: 'lp', pageId: 'p1' });

    expect(funnels.save).toHaveBeenCalledOnce();
    expect(events.publish).toHaveBeenCalledOnce();
    expect(funnel.steps).toEqual([{ stepSlug: 'lp', pageId: 'p1' }]);
  });

  it('throws when the funnel is not found', async () => {
    const funnels = { load: vi.fn().mockResolvedValue(null), save: vi.fn(), lastPublishedVersion: vi.fn() };
    const pages = { exists: vi.fn() };
    const events = { publish: vi.fn() };
    const sut = new FunnelComposingService({ funnels, pages, events });

    await expect(sut.addStep({ funnelId: 'missing', stepSlug: 'lp', pageId: 'p1' })).rejects.toThrow(/Funnel not found: missing/);
    expect(pages.exists).not.toHaveBeenCalled();
    expect(funnels.save).not.toHaveBeenCalled();
  });

  it('throws when the referenced page is not found', async () => {
    const funnel = Funnel.create({ id: 'f1', name: 'F' });
    const funnels = { load: vi.fn().mockResolvedValue(funnel), save: vi.fn(), lastPublishedVersion: vi.fn() };
    const pages = { exists: vi.fn().mockResolvedValue(false) };
    const events = { publish: vi.fn() };
    const sut = new FunnelComposingService({ funnels, pages, events });

    await expect(sut.addStep({ funnelId: 'f1', stepSlug: 'lp', pageId: 'missing' })).rejects.toThrow(/Referenced page not found: missing/);
    expect(funnels.save).not.toHaveBeenCalled();
  });

  it('removes a step and persists, without needing the page to still exist', async () => {
    const funnel = Funnel.create({ id: 'f1', name: 'F' });
    funnel.addStep({ stepSlug: 'up', pageId: 'deleted-page' });
    const funnels = { load: vi.fn().mockResolvedValue(funnel), save: vi.fn(), lastPublishedVersion: vi.fn() };
    const pages = { exists: vi.fn() };
    const events = { publish: vi.fn() };
    const sut = new FunnelComposingService({ funnels, pages, events });

    await sut.removeStep({ funnelId: 'f1', pageId: 'deleted-page' });

    expect(pages.exists).not.toHaveBeenCalled();
    expect(funnel.steps).toEqual([]);
    expect(funnels.save).toHaveBeenCalledOnce();
    expect(events.publish).toHaveBeenCalledOnce();
  });

  it('replaces a step page, requiring the new page to exist', async () => {
    const funnel = Funnel.create({ id: 'f1', name: 'F' });
    funnel.addStep({ stepSlug: 'up', pageId: 'old' });
    const funnels = { load: vi.fn().mockResolvedValue(funnel), save: vi.fn(), lastPublishedVersion: vi.fn() };
    const pages = { exists: vi.fn().mockResolvedValue(true) };
    const events = { publish: vi.fn() };
    const sut = new FunnelComposingService({ funnels, pages, events });

    await sut.replaceStep({ funnelId: 'f1', fromPageId: 'old', toPageId: 'new' });

    expect(funnel.steps).toEqual([{ stepSlug: 'up', pageId: 'new' }]);
    expect(funnels.save).toHaveBeenCalledOnce();
  });

  it('updates a step slug', async () => {
    const funnel = Funnel.create({ id: 'f1', name: 'F' });
    funnel.addStep({ stepSlug: 'up', pageId: 'p1' });
    const funnels = { load: vi.fn().mockResolvedValue(funnel), save: vi.fn(), lastPublishedVersion: vi.fn() };
    const pages = { exists: vi.fn() };
    const events = { publish: vi.fn() };
    const sut = new FunnelComposingService({ funnels, pages, events });

    await sut.setStepSlug({ funnelId: 'f1', pageId: 'p1', stepSlug: 'upsell' });

    expect(funnel.entryStepSlug).toBe('upsell');
    expect(funnels.save).toHaveBeenCalledOnce();
  });

  it('publishes a snapshot after saving and before emitting events', async () => {
    const funnel = Funnel.create({ id: 'f1', name: 'F' });
    const order: string[] = [];
    const funnels = { load: vi.fn().mockResolvedValue(funnel), save: vi.fn(async () => { order.push('save'); }), lastPublishedVersion: vi.fn() };
    const pages = { exists: vi.fn().mockResolvedValue(true) };
    const events = { publish: vi.fn(async () => { order.push('events'); }) };
    const publisher = { publish: vi.fn(async () => { order.push('publish'); }) };
    const sut = new FunnelComposingService({ funnels, pages, events, publisher });

    await sut.addStep({ funnelId: 'f1', stepSlug: 'lp', pageId: 'p1' });
    await sut.setStepSlug({ funnelId: 'f1', pageId: 'p1', stepSlug: 'landing' });
    await sut.removeStep({ funnelId: 'f1', pageId: 'p1' });

    expect(publisher.publish).toHaveBeenCalledTimes(3);
    expect(publisher.publish).toHaveBeenCalledWith(funnel);
    expect(order.slice(0, 3)).toEqual(['save', 'publish', 'events']);
  });

  describe('post-checkout domain coverage', () => {
    const dom = (id: string, host: string) => ({ id, host, isPrimary: false, attachedAt: new Date(0) });
    const setup = (pages: Array<{ id: string; name: string; type: string; domains: ReturnType<typeof dom>[] }>) => {
      const funnel = Funnel.create({ id: 'f1', name: 'F' });
      funnel.addStep({ stepSlug: 'co', pageId: 'c1' });
      const funnels = { load: vi.fn().mockResolvedValue(funnel), save: vi.fn(), lastPublishedVersion: vi.fn() };
      const coverage = { coveragePages: vi.fn().mockResolvedValue(pages) };
      const sut = new FunnelComposingService({ funnels, pages: { exists: vi.fn().mockResolvedValue(true) }, events: { publish: vi.fn() }, coverage });
      return { sut, funnels, coverage };
    };
    const checkout = { id: 'c1', name: 'Checkout', type: 'CHECKOUT', domains: [dom('d1', 'a.com'), dom('d2', 'b.com')] };

    it('rejects an upsell missing a checkout domain and does not save', async () => {
      const { sut, funnels } = setup([checkout, { id: 'u1', name: 'Upsell 1', type: 'UPSELL', domains: [dom('d1', 'a.com')] }]);
      await expect(sut.addStep({ funnelId: 'f1', stepSlug: 'up', pageId: 'u1' })).rejects.toThrow(
        'Step "Upsell 1" must be on every domain of checkout "Checkout"; missing: b.com',
      );
      expect(funnels.save).not.toHaveBeenCalled();
    });

    it('saves a landing page on a disjoint domain', async () => {
      const { sut, funnels } = setup([checkout, { id: 'l1', name: 'LP', type: 'LANDING', domains: [dom('d9', 'z.com')] }]);
      await sut.addStep({ funnelId: 'f1', stepSlug: 'lp', pageId: 'l1' });
      expect(funnels.save).toHaveBeenCalledOnce();
    });
  });

  describe('funnel URL on a checkout that opens the funnel', () => {
    const dom = (id: string) => ({ id, host: `${id}.com`, isPrimary: false, isDefault: false, attachedAt: new Date(0) });
    const setup = (types: Record<string, { type: string; domains: string[] }>, urlDomain: { id: string; host: string } | null) => {
      const funnel = Funnel.create({ id: 'f1', name: 'F' });
      funnel.addStep({ stepSlug: 'lp', pageId: 'lp' });
      funnel.addStep({ stepSlug: 'co', pageId: 'co' });
      const funnels = { load: vi.fn().mockResolvedValue(funnel), save: vi.fn(), lastPublishedVersion: vi.fn() };
      const coverage = {
        // Deliberately not in step order, as a database returns it.
        coveragePages: vi.fn(async (ids: string[]) => [...ids].reverse().map((id) => ({ id, name: id, type: types[id].type, domains: types[id].domains.map(dom) }))),
        funnelUrlDomain: vi.fn().mockResolvedValue(urlDomain),
      };
      return { funnels, sut: new FunnelComposingService({ funnels, pages: { exists: vi.fn().mockResolvedValue(true) }, events: { publish: vi.fn() }, coverage }) };
    };
    const types = { lp: { type: 'CUSTOM', domains: [] }, co: { type: 'CHECKOUT', domains: ['d1'] }, co2: { type: 'CHECKOUT', domains: ['d2'] } };

    it('refuses to remove the landing page when the checkout is not on the URL domain', async () => {
      const { sut, funnels } = setup(types, { id: 'd2', host: 'd2.com' });
      await expect(sut.removeStep({ funnelId: 'f1', pageId: 'lp' })).rejects.toThrow('checkout "co" opens the funnel');
      expect(funnels.save).not.toHaveBeenCalled();
    });

    it('judges the checkout that comes first in step order', async () => {
      const { sut, funnels } = setup(types, { id: 'd1', host: 'd1.com' });
      await sut.addStep({ funnelId: 'f1', stepSlug: 'co2', pageId: 'co2' });
      await sut.removeStep({ funnelId: 'f1', pageId: 'lp' });
      expect(funnels.save).toHaveBeenCalledTimes(2);
    });

    it('does not apply to a funnel without a URL', async () => {
      const { sut, funnels } = setup(types, null);
      await sut.removeStep({ funnelId: 'f1', pageId: 'lp' });
      expect(funnels.save).toHaveBeenCalledOnce();
    });
  });
});

describe('FunnelComposingService new-page preflight', () => {
  const at = new Date('2026-01-01');
  const dom = (id: string, host: string) => ({ id, host, isPrimary: false, isDefault: false, attachedAt: at });
  function setup() {
    const funnel = Funnel.create({ id: 'f1', name: 'F' });
    funnel.addStep({ stepSlug: 'checkout', pageId: 'co' });
    const funnels = { load: vi.fn().mockResolvedValue(funnel), save: vi.fn(), lastPublishedVersion: vi.fn() };
    const coverage = {
      coveragePages: vi.fn().mockResolvedValue([
        { id: 'co', name: 'Checkout', type: 'CHECKOUT', domains: [dom('d1', 'a.test'), dom('d2', 'b.test')] },
      ]),
    };
    const sut = new FunnelComposingService({ funnels, pages: { exists: vi.fn() }, events: { publish: vi.fn() }, coverage });
    return { sut, funnels };
  }

  it('lists the domains of the funnel checkout pages', async () => {
    expect((await setup().sut.checkoutDomainIds('f1')).sort()).toEqual(['d1', 'd2']);
  });

  it('rejects a step slug already used in the funnel', async () => {
    await expect(
      setup().sut.assertCanAddNewPage({ funnelId: 'f1', stepSlug: 'checkout', page: { name: 'LP', type: 'CUSTOM', domains: [] } }),
    ).rejects.toThrow(FunnelStepError);
  });

  it('rejects an upsell missing a checkout domain, naming the host', async () => {
    await expect(
      setup().sut.assertCanAddNewPage({
        funnelId: 'f1',
        stepSlug: 'up',
        page: { name: 'Upsell', type: 'UPSELL', domains: [dom('d1', 'a.test')] },
      }),
    ).rejects.toThrow(/b\.test/);
  });

  it('accepts a custom page on any domain and does not save the funnel', async () => {
    const { sut, funnels } = setup();
    await sut.assertCanAddNewPage({ funnelId: 'f1', stepSlug: 'lp', page: { name: 'LP', type: 'CUSTOM', domains: [dom('d9', 'z.test')] } });
    expect(funnels.save).not.toHaveBeenCalled();
  });

  it('throws when the funnel does not exist', async () => {
    const { sut, funnels } = setup();
    funnels.load.mockResolvedValue(null);
    await expect(
      sut.assertCanAddNewPage({ funnelId: 'nope', stepSlug: 'lp', page: { name: 'LP', type: 'CUSTOM', domains: [] } }),
    ).rejects.toThrow(/Funnel not found: nope/);
  });
});

