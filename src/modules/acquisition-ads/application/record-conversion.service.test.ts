import { describe, it, expect, vi } from 'vitest';
import { RecordConversionService } from './record-conversion.service';
import { EventMappingProfile } from '../domain/mapping/event-mapping-profile';
import { AttributionTouch } from '../domain/value-objects/attribution-touch';
import { ClickIdentifier } from '../domain/value-objects/click-identifier';
import { Money } from '../../shared-kernel/money';

function deps(over: Record<string, unknown> = {}) {
  const saved: any[] = [];
  const enqueued: any[] = [];
  const profile = EventMappingProfile.draft({
    id: 'm1',
    rules: [{ trigger: 'Purchase', platformEventName: 'Purchase', destinationId: 'd1', enabled: true }],
  }).activate();
  return {
    saved,
    enqueued,
    svc: new RecordConversionService({
      mappingRepo: { findActive: async () => profile, save: async () => {} },
      attributionStore: {
        get: async () =>
          AttributionTouch.create({
            clickIdentifiers: ClickIdentifier.fromQuery({ fbclid: 'x' }, { landingUrlTimestampMs: 1 }),
            landingUrl: 'https://shop.test/n/a',
          }),
        put: async () => {},
      },
      postbackRepo: {
        findByDedup: async () => null,
        findById: async () => null,
        claimDuePending: async () => [],
        save: async (p: any) => { saved.push(p); },
      },
      jobQueue: { enqueue: async (j: any) => { enqueued.push(j); } },
      events: { publish: async () => {} },
      newId: () => 'pb-' + saved.length,
      ...over,
    } as any),
  };
}

describe('RecordConversionService', () => {
  const twoDestinations = () => EventMappingProfile.draft({
    id: 'm2',
    rules: [
      { trigger: 'Purchase', platformEventName: 'Purchase', destinationId: 'pixel-a', enabled: true },
      { trigger: 'Purchase', platformEventName: 'Purchase', destinationId: 'pixel-b', enabled: true },
    ],
  }).activate();
  const connections: Record<string, { destinations: { id: string }[] }> = {
    'conn-a': { destinations: [{ id: 'pixel-a' }] },
    'conn-b': { destinations: [{ id: 'pixel-b' }] },
    'conn-c': { destinations: [{ id: 'pixel-c' }] },
  };
  const scoped = (bound: string[]) => deps({
    mappingRepo: { findActive: async () => twoDestinations(), save: async () => {} },
    funnelBindings: { listByFunnel: async () => bound.map((connectionId) => ({ connectionId })) },
    connectionRepo: { findById: async (id: string) => connections[id] ?? null },
  });
  const purchase = { trigger: 'Purchase' as const, sessionId: 's1', saleId: 'sale1', funnelId: 'f-brand-b', eventTimeMs: 1, consentLevel: 'GRANTED' as const };

  it('reports a funnel bound to an ad account only to that account\'s destinations', async () => {
    const { svc, saved } = scoped(['conn-b']);
    await svc.recordConversion({ ...purchase, sourceUrl: 'https://shop-b.test/' });
    expect(saved.map((p) => p.destinationId)).toEqual(['pixel-b']);
    expect(saved[0].event.sourceUrl).toBe('https://shop-b.test/');
  });

  it('reports an unbound funnel to every mapped destination', async () => {
    const { svc, saved } = scoped([]);
    await svc.recordConversion(purchase);
    expect(saved.map((p) => p.destinationId)).toEqual(['pixel-a', 'pixel-b']);
  });

  it('uses eventIdOverride as the event id for every destination', async () => {
    const { svc, saved } = scoped([]);
    await svc.recordConversion({ ...purchase, eventIdOverride: 'T263150963' });
    expect(saved.map((p) => p.event.eventId)).toEqual(['T263150963', 'T263150963']);
  });

  it('requireFunnelBinding with empty funnelId enqueues nothing', async () => {
    const { svc, saved } = scoped(['conn-a']);
    const res = await svc.recordConversion({ ...purchase, funnelId: '', requireFunnelBinding: true });
    expect(res).toEqual({ enqueuedPostbacks: 0, skipReason: 'no-funnel' });
    expect(saved).toEqual([]);
  });

  it('requireFunnelBinding with unbound funnel enqueues nothing', async () => {
    const { svc, saved } = scoped([]);
    const res = await svc.recordConversion({ ...purchase, requireFunnelBinding: true });
    expect(res).toEqual({ enqueuedPostbacks: 0, skipReason: 'unbound-funnel' });
    expect(saved).toEqual([]);
  });

  it('requireFunnelBinding with bound funnel sends only to bound destinations', async () => {
    const { svc, saved } = scoped(['conn-b']);
    const res = await svc.recordConversion({ ...purchase, requireFunnelBinding: true });
    expect(res.enqueuedPostbacks).toBe(1);
    expect(saved.map((p) => p.destinationId)).toEqual(['pixel-b']);
  });

  it('requireFunnelBinding with bound destinations that have no mapping reports no-mapping', async () => {
    const { svc, saved } = scoped(['conn-c']);
    const res = await svc.recordConversion({ ...purchase, requireFunnelBinding: true });
    expect(res).toEqual({ enqueuedPostbacks: 0, skipReason: 'no-mapping' });
    expect(saved).toEqual([]);
  });

  it('without requireFunnelBinding bound-but-unmapped destinations keep the plain result', async () => {
    const { svc, saved } = scoped(['conn-c']);
    expect(await svc.recordConversion(purchase)).toEqual({ enqueuedPostbacks: 0 });
    expect(saved).toEqual([]);
  });

  it('without requireFunnelBinding an unbound funnel still sends to all', async () => {
    const { svc, saved } = scoped([]);
    const res = await svc.recordConversion(purchase);
    expect(res.enqueuedPostbacks).toBe(2);
    expect(saved).toHaveLength(2);
  });

  it('creates one Postback per destination rule and enqueues a dispatch job', async () => {
    const { svc, saved, enqueued } = deps();
    const res = await svc.recordConversion({
      trigger: 'Purchase', sessionId: 's1', saleId: 'sale1', funnelId: 'f1',
      eventTimeMs: 1700, value: Money.of(2999, 'USD'), consentLevel: 'GRANTED',
      contactHandle: { emailSha256: 'a'.repeat(64) },
    });
    expect(res.enqueuedPostbacks).toBe(1);
    expect(saved[0].status).toBe('PENDING');
    expect(saved[0].eventId).toBe('Purchase:s1:sale1');
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0].kind).toBe('ads.postback.dispatch');
    expect(enqueued[0].idempotencyKey).toBe('Purchase:s1:sale1:d1');
  });

  it('suppresses (no enqueue) when consent is DENIED', async () => {
    const { svc, saved, enqueued } = deps();
    const res = await svc.recordConversion({
      trigger: 'Purchase', sessionId: 's1', saleId: 'sale1', funnelId: 'f1',
      eventTimeMs: 1, consentLevel: 'DENIED',
    });
    expect(res.enqueuedPostbacks).toBe(0);
    expect(saved[0].status).toBe('SUPPRESSED');
    expect(enqueued).toHaveLength(0);
  });

  it('is idempotent: an existing dedup row is not re-created or re-enqueued', async () => {
    const existing = { status: 'PENDING' };
    const { svc, saved, enqueued } = deps({
      postbackRepo: {
        findByDedup: async () => existing,
        findById: async () => null,
        claimDuePending: async () => [],
        save: async (p: any) => saved.push(p),
      },
    });
    const res = await svc.recordConversion({
      trigger: 'Purchase', sessionId: 's1', saleId: 'sale1', funnelId: 'f1',
      eventTimeMs: 1, consentLevel: 'GRANTED',
    });
    expect(res.enqueuedPostbacks).toBe(0);
    expect(saved).toHaveLength(0);
    expect(enqueued).toHaveLength(0);
  });

  describe('default Purchase mapping for never-configured destinations', () => {
    const conn = (id: string, platform: string, destId: string) => ({
      id, platform, destinations: [{ id: destId }], isCapiCapable: () => true,
    });
    const withConnections = (profileRules: any[] | null, connections: any[]) => deps({
      mappingRepo: {
        findActive: async () => (profileRules ? EventMappingProfile.draft({ id: 'm', rules: profileRules }).activate() : null),
        save: async () => {},
      },
      connectionRepo: { findById: async () => null, list: async () => connections },
    });
    const purchase = { trigger: 'Purchase' as const, sessionId: 's1', saleId: 'sale1', funnelId: '', eventTimeMs: 1, consentLevel: 'GRANTED' as const };

    it('sends Purchase with each platform default name when no profile exists yet', async () => {
      const { svc, saved } = withConnections(null, [conn('c1', 'BING_ADS', 'tag-1'), conn('c2', 'TIKTOK', 'px-2')]);
      const res = await svc.recordConversion(purchase);
      expect(res.enqueuedPostbacks).toBe(2);
      expect(saved.map((p) => [p.destinationId, p.event.eventName])).toEqual([['tag-1', 'purchase'], ['px-2', 'CompletePayment']]);
    });

    it('does not fall back for a destination the user configured, even to nothing (disabled marker)', async () => {
      const { svc, saved } = withConnections(
        [
          { trigger: 'Purchase', platformEventName: 'Purchase', destinationId: 'px-meta', enabled: true },
          { trigger: 'Purchase', platformEventName: '', destinationId: 'tag-1', enabled: false },
        ],
        [conn('c0', 'FACEBOOK', 'px-meta'), conn('c1', 'BING_ADS', 'tag-1'), conn('c3', 'BING_ADS', 'tag-3')],
      );
      await svc.recordConversion(purchase);
      expect(saved.map((p) => [p.destinationId, p.event.eventName])).toEqual([['px-meta', 'Purchase'], ['tag-3', 'purchase']]);
    });

    it('never defaults the funnel-step triggers', async () => {
      const { svc, saved } = withConnections(null, [conn('c1', 'BING_ADS', 'tag-1')]);
      const res = await svc.recordConversion({ ...purchase, trigger: 'PageView' });
      expect(res).toEqual({ enqueuedPostbacks: 0, skipReason: 'no-mapping' });
      expect(saved).toEqual([]);
    });
  });
});
