import type { MetaEventData } from '../domain/value-objects/meta-event-data';
import { Postback } from '../domain/postback/postback';
import { EventNormalizationService } from '../domain/services/event-normalization';
import { ConsentGate } from '../domain/services/consent-gate';
import { RetryPolicy } from '../domain/value-objects/retry-policy';
import { HashedIdentity } from '../domain/value-objects/hashed-identity';
import { ConsentState, type ConsentLevel } from '../domain/value-objects/consent-state';
import type { AttributionTouch } from '../domain/value-objects/attribution-touch';
import { canonicalAdPlatform, type AdPlatform } from '../domain/value-objects/click-identifier';
import type { Money } from '../../shared-kernel/money';
import type { InternalTrigger } from '../domain/mapping/event-mapping-profile';
import { defaultRulesForUnconfigured } from '../domain/mapping/platform-events';
import type {
  EventMappingRepositoryPort,
  PostbackRepositoryPort,
  AttributionStorePort,
  ConnectionRepositoryPort,
  AdPixelLookupPort,
} from './ports/outbound';
import type { ConversionSkipReason } from './ports/inbound';
import type { FunnelBindingRepo } from './ports/funnel-binding-repo';

type Connections = Awaited<ReturnType<ConnectionRepositoryPort['list']>>;

interface Deps {
  mappingRepo: EventMappingRepositoryPort;
  attributionStore: AttributionStorePort;
  postbackRepo: PostbackRepositoryPort;
  jobQueue: { enqueue(job: { kind: string; idempotencyKey: string; payload: unknown }): Promise<void> };
  events: { publish(event: { type: string; payload: unknown }): Promise<void> };
  newId: () => string;
  funnelBindings?: Pick<FunnelBindingRepo, 'listByFunnel'>;
  connectionRepo?: Pick<ConnectionRepositoryPort, 'findById'> & Partial<Pick<ConnectionRepositoryPort, 'list'>>;
  adPixels?: AdPixelLookupPort;
}

export class RecordConversionService {
  private readonly normalizer = new EventNormalizationService();
  private readonly consentGate = new ConsentGate();

  constructor(private readonly deps: Deps) {}

  async recordConversion(input: {
    trigger: InternalTrigger;
    sessionId: string;
    saleId?: string;
    funnelId: string;
    eventTimeMs: number;
    value?: Money;
    sourceUrl?: string;
    consentLevel: ConsentLevel;
    meta?: MetaEventData;
    metaConsent?: 'GRANTED' | 'DENIED';
    contactHandle?: { emailSha256?: string; phoneSha256?: string };
    eventIdOverride?: string;
    requireFunnelBinding?: boolean;
  }): Promise<{ enqueuedPostbacks: number; skipReason?: ConversionSkipReason }> {
    const profile = await this.deps.mappingRepo.findActive();
    const connections = await this.deps.connectionRepo?.list?.();
    const fallbackRules = this.fallbackRules(input.trigger, profile, connections);
    const platforms = new Map<string, AdPlatform>();
    for (const c of connections ?? []) {
      for (const d of c.destinations) platforms.set(d.id, canonicalAdPlatform(c.platform));
    }
    if (!profile && fallbackRules.length === 0) return { enqueuedPostbacks: 0, skipReason: 'no-mapping' };

    const conversions = this.normalizer.normalize({
      trigger: input.trigger,
      profile,
      fallbackRules,
      sessionId: input.sessionId,
      saleId: input.saleId,
      eventTimeMs: input.eventTimeMs,
      value: input.value,
      sourceUrl: input.sourceUrl,
      eventIdOverride: input.eventIdOverride,
    });
    const touch = await this.deps.attributionStore.get(`attr:${input.sessionId}`);
    let allowed = await this.boundDestinationIds(input.funnelId);
    if (input.requireFunnelBinding && !allowed) {
      if (!input.funnelId) return { enqueuedPostbacks: 0, skipReason: 'no-funnel' };
      const resolved = await this.adPixelDestination(touch?.landingUrl, connections);
      if ('skipReason' in resolved) return { enqueuedPostbacks: 0, skipReason: resolved.skipReason };
      allowed = new Set([resolved.destinationId]);
    }
    let scoped = allowed ? conversions.filter((c) => allowed.has(c.destinationId)) : conversions;
    if (input.trigger !== 'Purchase') scoped = await this.stepConversions(scoped, touch, allowed !== null, platforms, connections);
    else if (!allowed) scoped = await this.adPixelOrAll(scoped, touch, connections);
    if (input.requireFunnelBinding && scoped.length === 0) return { enqueuedPostbacks: 0, skipReason: 'no-mapping' };

    // Never enrich a broadcast fallback across unrelated pixels.
    const targeted = allowed !== null || scoped.filter(c => platforms.get(c.destinationId) === 'META').length === 1;

    const hashedIdentity = HashedIdentity.fromContactHandle(input.contactHandle ?? {});
    const clickIdentifiers = touch ? [...touch.clickIdentifiers] : [];

    let enqueued = 0;

    for (const c of scoped) {
      const existing = await this.deps.postbackRepo.findByDedup(c.destinationId, c.event.eventId);
      if (existing) continue;

      const isMeta = platforms.get(c.destinationId) === 'META';
      const denied = input.consentLevel === 'DENIED' || (isMeta && input.metaConsent === 'DENIED');
      const granted = isMeta && targeted && input.metaConsent === 'GRANTED';
      const level = denied ? 'DENIED' : granted ? 'GRANTED' : input.consentLevel;
      const decision = this.consentGate.decide(ConsentState.fromLevel(level));
      const match = decision === 'SEND_FULL' ? input.meta?.match : undefined;
      const meta = isMeta && targeted && !denied && input.meta
        ? { ...input.meta, match: match && { ...match, fbp: match.fbp ?? touch?.fbp } }
        : undefined;
      const postback = Postback.create({
        id: this.deps.newId(),
        destinationId: c.destinationId,
        event: c.event,
        retryPolicy: RetryPolicy.default(),
        // Persist the gate's decision: dispatch happens later, in another process, and must not
        // be free to assume full consent.
        dispatchContext: denied ? undefined : {
          clickIdentifiers, consentDecision: decision, meta,
          hashedIdentity: decision === 'SEND_FULL' ? hashedIdentity : HashedIdentity.fromContactHandle({}),
        },
      });

      if (decision === 'SUPPRESS') {
        postback.suppress('consent_denied');
        await this.deps.postbackRepo.save(postback);
        await this.deps.events.publish({ type: 'ConversionSuppressed', payload: { postbackId: postback.id } });
        continue;
      }

      await this.deps.postbackRepo.save(postback);
      await this.deps.jobQueue.enqueue({
        kind: 'ads.postback.dispatch',
        idempotencyKey: `${c.event.eventId}:${c.destinationId}`,
        payload: { postbackId: postback.id },
      });
      await this.deps.events.publish({ type: 'ConversionReported', payload: { postbackId: postback.id } });
      enqueued += 1;
    }

    return { enqueuedPostbacks: enqueued };
  }

  private fallbackRules(trigger: InternalTrigger, profile: Awaited<ReturnType<EventMappingRepositoryPort['findActive']>>, connections?: Connections) {
    if (!connections) return [];
    return defaultRulesForUnconfigured({
      trigger,
      configuredDestinationIds: new Set((profile?.rules ?? []).map((r) => r.destinationId)),
      destinations: connections
        .filter((c) => c.isCapiCapable())
        .flatMap((c) => c.destinations.map((d) => ({ destinationId: d.id, platform: c.platform }))),
    });
  }

  // An order is worth more than a tidy pixel: narrow to the clicked ad's pixel only when that still
  // leaves somewhere to send it.
  private async adPixelOrAll<T extends { destinationId: string }>(conversions: T[], touch: AttributionTouch | null, connections?: Connections): Promise<T[]> {
    if (conversions.length < 2) return conversions;
    const resolved = await this.adPixelDestination(touch?.landingUrl, connections);
    if (!('destinationId' in resolved)) return conversions;
    const own = conversions.filter((c) => c.destinationId === resolved.destinationId);
    return own.length > 0 ? own : conversions;
  }

  // Funnel-step events fire on every visit, so they go only where they can be matched to a click.
  // Meta rejects an event without user data (2804050), and a visit from one brand's ad must not
  // train the pixels of the others.
  private async stepConversions<T extends { destinationId: string }>(
    conversions: T[],
    touch: AttributionTouch | null,
    bound: boolean,
    platforms: Map<string, AdPlatform>,
    connections?: Connections,
  ): Promise<T[]> {
    if (conversions.length === 0 || !connections) return conversions;
    const clicked = new Set(touch?.clickIdentifiers.map((c) => c.platform));
    const isMeta = (c: T) => platforms.get(c.destinationId) === 'META';
    if (bound) return conversions.filter((c) => !isMeta(c) || clicked.has('META'));

    const matching = conversions.filter((c) => {
      const platform = platforms.get(c.destinationId);
      return platform !== undefined && clicked.has(platform);
    });
    const meta = matching.filter(isMeta);
    if (meta.length === 0) return matching;
    const resolved = await this.adPixelDestination(touch?.landingUrl, connections);
    const keepMeta = (c: T) =>
      'destinationId' in resolved
        ? c.destinationId === resolved.destinationId
        : meta.length === 1 && resolved.skipReason !== 'pixel-not-connected';
    return matching.filter((c) => !isMeta(c) || keepMeta(c));
  }

  // The landing URL and the click id come from the same touch, so the ad found here is the one
  // whose click is being reported.
  private async adPixelDestination(
    landingUrl: string | undefined,
    connections?: Connections,
  ): Promise<{ destinationId: string } | { skipReason: ConversionSkipReason }> {
    const { adPixels } = this.deps;
    if (!adPixels || !connections) return { skipReason: 'unbound-funnel' };
    const adId = landingAdId(landingUrl);
    if (!adId) return { skipReason: 'no-ad' };
    const pixelId = await adPixels.pixelForAd(adId);
    if (!pixelId) return { skipReason: 'no-ad-pixel' };
    for (const c of connections) {
      if (canonicalAdPlatform(c.platform) !== 'META' || !c.isCapiCapable()) continue;
      const destination = c.destinations.find((d) => d.kind === 'PIXEL' && d.externalId === pixelId);
      if (destination) return { destinationId: destination.id };
    }
    return { skipReason: 'pixel-not-connected' };
  }

  // A funnel bound to ad accounts (its Marketing tab) reports only to those accounts, so each brand's
  // sales reach only its own pixels.
  private async boundDestinationIds(funnelId: string): Promise<Set<string> | null> {
    const { funnelBindings, connectionRepo } = this.deps;
    if (!funnelId || !funnelBindings || !connectionRepo) return null;
    const bindings = await funnelBindings.listByFunnel(funnelId);
    if (bindings.length === 0) return null;
    const ids = new Set<string>();
    for (const b of bindings) {
      const connection = await connectionRepo.findById(b.connectionId);
      for (const d of connection?.destinations ?? []) ids.add(d.id);
    }
    return ids;
  }
}

function landingAdId(landingUrl: string | undefined): string | null {
  if (!landingUrl || !URL.canParse(landingUrl)) return null;
  const adId = new URL(landingUrl).searchParams.get('ad_id') ?? '';
  return /^\d+$/.test(adId) ? adId : null;
}
