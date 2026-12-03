import { Postback } from '../domain/postback/postback';
import { EventNormalizationService } from '../domain/services/event-normalization';
import { ConsentGate } from '../domain/services/consent-gate';
import { RetryPolicy } from '../domain/value-objects/retry-policy';
import { HashedIdentity } from '../domain/value-objects/hashed-identity';
import { ConsentState, type ConsentLevel } from '../domain/value-objects/consent-state';
import type { Money } from '../../shared-kernel/money';
import type { InternalTrigger } from '../domain/mapping/event-mapping-profile';
import { defaultRulesForUnconfigured } from '../domain/mapping/platform-events';
import type {
  EventMappingRepositoryPort,
  PostbackRepositoryPort,
  AttributionStorePort,
  ConnectionRepositoryPort,
} from './ports/outbound';
import type { FunnelBindingRepo } from './ports/funnel-binding-repo';

interface Deps {
  mappingRepo: EventMappingRepositoryPort;
  attributionStore: AttributionStorePort;
  postbackRepo: PostbackRepositoryPort;
  jobQueue: { enqueue(job: { kind: string; idempotencyKey: string; payload: unknown }): Promise<void> };
  events: { publish(event: { type: string; payload: unknown }): Promise<void> };
  newId: () => string;
  funnelBindings?: Pick<FunnelBindingRepo, 'listByFunnel'>;
  connectionRepo?: Pick<ConnectionRepositoryPort, 'findById'> & Partial<Pick<ConnectionRepositoryPort, 'list'>>;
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
    contactHandle?: { emailSha256?: string; phoneSha256?: string };
    eventIdOverride?: string;
    requireFunnelBinding?: boolean;
  }): Promise<{ enqueuedPostbacks: number; skipReason?: 'no-funnel' | 'unbound-funnel' | 'no-mapping' }> {
    const profile = await this.deps.mappingRepo.findActive();
    const fallbackRules = await this.fallbackRules(input.trigger, profile);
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
    const allowed = await this.boundDestinationIds(input.funnelId);
    if (input.requireFunnelBinding && !allowed) {
      return { enqueuedPostbacks: 0, skipReason: input.funnelId ? 'unbound-funnel' : 'no-funnel' };
    }
    const scoped = allowed ? conversions.filter((c) => allowed.has(c.destinationId)) : conversions;
    if (input.requireFunnelBinding && scoped.length === 0) return { enqueuedPostbacks: 0, skipReason: 'no-mapping' };

    const decision = this.consentGate.decide(ConsentState.fromLevel(input.consentLevel));

    const touch = await this.deps.attributionStore.get(`attr:${input.sessionId}`);
    const hashedIdentity = HashedIdentity.fromContactHandle(input.contactHandle ?? {});
    const clickIdentifiers = touch ? [...touch.clickIdentifiers] : [];

    let enqueued = 0;

    for (const c of scoped) {
      const existing = await this.deps.postbackRepo.findByDedup(c.destinationId, c.event.eventId);
      if (existing) continue;

      const postback = Postback.create({
        id: this.deps.newId(),
        destinationId: c.destinationId,
        event: c.event,
        retryPolicy: RetryPolicy.default(),
        // Persist the gate's decision: dispatch happens later, in another process, and must not
        // be free to assume full consent.
        dispatchContext: { clickIdentifiers, hashedIdentity, consentDecision: decision },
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

  private async fallbackRules(trigger: InternalTrigger, profile: Awaited<ReturnType<EventMappingRepositoryPort['findActive']>>) {
    const list = this.deps.connectionRepo?.list;
    if (!list) return [];
    const connections = await list.call(this.deps.connectionRepo);
    return defaultRulesForUnconfigured({
      trigger,
      configuredDestinationIds: new Set((profile?.rules ?? []).map((r) => r.destinationId)),
      destinations: connections
        .filter((c) => c.isCapiCapable())
        .flatMap((c) => c.destinations.map((d) => ({ destinationId: d.id, platform: c.platform }))),
    });
  }

  // A funnel bound to ad accounts (its Marketing tab) reports only to those accounts, so each brand's
  // sales reach only its own pixels. An unbound funnel keeps reporting to every mapped destination.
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
