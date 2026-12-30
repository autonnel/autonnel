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

  describe('automatic pixel for an unbound funnel', () => {
    const meta = (destId: string, pixel: string, over: Record<string, unknown> = {}) => ({
      id: `conn-${destId}`, platform: 'FACEBOOK', destinations: [{ id: destId, kind: 'PIXEL', externalId: pixel }],
      isCapiCapable: () => true, ...over,
    });
    const auto = (over: {
      landingUrl?: string | null; pixel?: string | null; connections?: any[]; bound?: string[];
    } = {}) => {
      const connections = over.connections ?? [meta('pixel-a', '111'), meta('pixel-b', '222')];
      const pixelForAd = vi.fn(async () => (over.pixel === undefined ? '222' : over.pixel));
      const landingUrl = over.landingUrl === undefined ? 'https://shop.test/lp?campaign_id=1&ad_id=9001&fbclid=x' : over.landingUrl;
      return {
        pixelForAd,
        ...deps({
          mappingRepo: { findActive: async () => twoDestinations(), save: async () => {} },
          funnelBindings: { listByFunnel: async () => (over.bound ?? []).map((connectionId) => ({ connectionId })) },
          connectionRepo: { findById: async (id: string) => connections.find((c) => c.id === id) ?? null, list: async () => connections },
          adPixels: { pixelForAd },
          attributionStore: {
            get: async () => (landingUrl === null ? null : AttributionTouch.create({ clickIdentifiers: [], landingUrl })),
            put: async () => {},
          },
        }),
      };
    };
    const affiliate = { ...purchase, requireFunnelBinding: true };

    it('sends only to the pixel the clicked ad optimizes for', async () => {
      const { svc, saved, pixelForAd } = auto();
      expect(await svc.recordConversion(affiliate)).toEqual({ enqueuedPostbacks: 1 });
      expect(pixelForAd).toHaveBeenCalledWith('9001');
      expect(saved.map((p) => p.destinationId)).toEqual(['pixel-b']);
    });

    it('lets a manual binding win over the ad pixel', async () => {
      const { svc, saved, pixelForAd } = auto({ bound: ['conn-pixel-a'] });
      await svc.recordConversion(affiliate);
      expect(saved.map((p) => p.destinationId)).toEqual(['pixel-a']);
      expect(pixelForAd).not.toHaveBeenCalled();
    });

    it.each([
      ['no touch', { landingUrl: null }, 'no-ad'],
      ['no ad id', { landingUrl: 'https://shop.test/lp?fbclid=x' }, 'no-ad'],
      ['an unreplaced macro', { landingUrl: 'https://shop.test/lp?ad_id={{ad.id}}' }, 'no-ad'],
      ['an unparseable landing url', { landingUrl: 'not a url' }, 'no-ad'],
      ['an ad without a known pixel', { pixel: null }, 'no-ad-pixel'],
      ['a pixel that is not connected', { pixel: '333' }, 'pixel-not-connected'],
      ['a revoked pixel connection', { connections: [meta('pixel-b', '222', { isCapiCapable: () => false })] }, 'pixel-not-connected'],
      ['another platform with the same id', { connections: [meta('pixel-b', '222', { platform: 'TIKTOK' })] }, 'pixel-not-connected'],
      ['a connected pixel without a Purchase mapping', { pixel: '444', connections: [meta('pixel-d', '444', { platform: 'FACEBOOK' })] }, null],
    ])('handles %s', async (_name, over, skipReason) => {
      const { svc, saved } = auto(over as any);
      const res = await svc.recordConversion(affiliate);
      if (skipReason) {
        expect(res).toEqual({ enqueuedPostbacks: 0, skipReason });
        expect(saved).toEqual([]);
      } else {
        // A never-configured destination still gets the default Purchase mapping.
        expect(saved.map((p) => p.destinationId)).toEqual(['pixel-d']);
      }
    });

    it('sends once when two connections hold the same pixel', async () => {
      const { svc, saved } = auto({ connections: [meta('pixel-a', '222'), meta('pixel-b', '222')] });
      await svc.recordConversion(affiliate);
      expect(saved.map((p) => p.destinationId)).toEqual(['pixel-a']);
    });

    it.each([
      ['the clicked ad pixel only', {}, ['pixel-b']],
      ['every mapped destination without an ad', { landingUrl: 'https://shop.test/lp' }, ['pixel-a', 'pixel-b']],
      ['every mapped destination without a touch', { landingUrl: null }, ['pixel-a', 'pixel-b']],
      ['every mapped destination when the pixel is unknown', { pixel: null }, ['pixel-a', 'pixel-b']],
      ['every mapped destination when the pixel is not connected', { pixel: '333' }, ['pixel-a', 'pixel-b']],
      ['the bound account even when the ad uses another pixel', { bound: ['conn-pixel-a'] }, ['pixel-a']],
    ])('sends a store order to %s', async (_name, over, expected) => {
      const { svc, saved } = auto(over);
      await svc.recordConversion(purchase);
      expect(saved.map((p) => p.destinationId)).toEqual(expected);
    });

    it('never loses a store order because Purchase is off for the ad pixel', async () => {
      const connections = [meta('pixel-a', '111'), meta('pixel-b', '222')];
      const { svc, saved } = deps({
        mappingRepo: {
          findActive: async () => EventMappingProfile.draft({
            id: 'm',
            rules: [
              { trigger: 'Purchase', platformEventName: 'Purchase', destinationId: 'pixel-a', enabled: true },
              { trigger: 'Purchase', platformEventName: '', destinationId: 'pixel-b', enabled: false },
            ],
          }).activate(),
          save: async () => {},
        },
        connectionRepo: { findById: async () => null, list: async () => connections },
        adPixels: { pixelForAd: async () => '222' },
        attributionStore: {
          get: async () => AttributionTouch.create({ clickIdentifiers: [], landingUrl: 'https://shop.test/lp?ad_id=9001' }),
          put: async () => {},
        },
      });
      await svc.recordConversion(purchase);
      expect(saved.map((p) => p.destinationId)).toEqual(['pixel-a']);
    });
  });

  describe('funnel-step events', () => {
    const ALL = ['px-a', 'px-b', 'tt'];
    const connection = (destId: string, platform: string, externalId: string) => ({
      id: `conn-${destId}`, platform, destinations: [{ id: destId, kind: 'PIXEL', externalId }], isCapiCapable: () => true,
    });
    const step = async (over: { query?: Record<string, string>; pixel?: string | null; bound?: string[]; mapped?: string[]; trigger?: any }) => {
      const connections = [connection('px-a', 'FACEBOOK', '111'), connection('px-b', 'META', '222'), connection('tt', 'TIKTOK', 'T1')];
      const trigger = over.trigger ?? 'PageView';
      const query = over.query ?? {};
      const { svc, saved } = deps({
        mappingRepo: {
          findActive: async () => EventMappingProfile.draft({
            id: 'm', rules: (over.mapped ?? ALL).map((destinationId) => ({ trigger, platformEventName: 'E', destinationId, enabled: true })),
          }).activate(),
          save: async () => {},
        },
        funnelBindings: { listByFunnel: async () => (over.bound ?? []).map((connectionId) => ({ connectionId })) },
        connectionRepo: { findById: async (id: string) => connections.find((c) => c.id === id) ?? null, list: async () => connections },
        adPixels: { pixelForAd: async () => over.pixel ?? null },
        attributionStore: {
          get: async () => Object.keys(query).length === 0 ? null : AttributionTouch.create({
            clickIdentifiers: ClickIdentifier.fromQuery(query, { landingUrlTimestampMs: 1 }),
            landingUrl: `https://shop.test/lp?${new URLSearchParams(query)}`,
          }),
          put: async () => {},
        },
      });
      await svc.recordConversion({ ...purchase, trigger });
      return saved.map((p) => p.destinationId);
    };

    it.each([
      ['a visitor without a click', {}, []],
      ['a Meta click with a known ad pixel', { query: { fbclid: 'x', ad_id: '9' }, pixel: '222' }, ['px-b']],
      ['a Meta click whose pixel is unknown, several pixels mapped', { query: { fbclid: 'x', ad_id: '9' } }, []],
      ['a Meta click without an ad id, several pixels mapped', { query: { fbclid: 'x' } }, []],
      ['a Meta click whose pixel is unknown, one pixel mapped', { query: { fbclid: 'x' }, mapped: ['px-a', 'tt'] }, ['px-a']],
      ['a Meta click for a pixel that is not connected', { query: { fbclid: 'x', ad_id: '9' }, pixel: '333', mapped: ['px-a'] }, []],
      ['a TikTok click', { query: { ttclid: 'x' } }, ['tt']],
      ['a bound funnel without a click', { bound: ['conn-px-a', 'conn-tt'] }, ['tt']],
      ['a bound funnel with a Meta click for another pixel', { bound: ['conn-px-a'], query: { fbclid: 'x', ad_id: '9' }, pixel: '222' }, ['px-a']],
      ['a checkout view', { trigger: 'CheckoutView', query: { fbclid: 'x', ad_id: '9' }, pixel: '111' }, ['px-a']],
      ['a purchase without a click', { trigger: 'Purchase' }, ALL],
    ])('routes %s', async (_name, over, expected) => {
      expect(await step(over as any)).toEqual(expected);
    });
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
