import { ConversionEvent } from '../value-objects/conversion-event';
import { DeduplicationKeyDeriver } from './deduplication-key-deriver';
import type { EventMappingProfile, InternalTrigger, MappingRule } from '../mapping/event-mapping-profile';
import type { Money } from '../../../shared-kernel/money';

export interface NormalizedConversion {
  destinationId: string;
  event: ConversionEvent;
}

interface NormalizeInput {
  trigger: InternalTrigger;
  profile: EventMappingProfile | null;
  // Rules for destinations the profile does not cover (see defaultRulesForUnconfigured).
  fallbackRules?: MappingRule[];
  sessionId: string;
  saleId?: string;
  eventTimeMs: number;
  value?: Money;
  sourceUrl?: string;
  eventIdOverride?: string;
}

export class EventNormalizationService {
  constructor(private readonly deriver = new DeduplicationKeyDeriver()) {}

  normalize(input: NormalizeInput): NormalizedConversion[] {
    const eventId = input.eventIdOverride ?? this.deriver.derive({
      trigger: input.trigger,
      sessionId: input.sessionId,
      saleId: input.saleId,
    });
    const rules = [...(input.profile?.rulesForTrigger(input.trigger) ?? []), ...(input.fallbackRules ?? [])];
    return rules.map((rule) => ({
      destinationId: rule.destinationId,
      event: ConversionEvent.create({
        eventName: rule.platformEventName,
        eventId,
        eventTimeMs: input.eventTimeMs,
        value: input.value,
        sourceUrl: input.sourceUrl,
      }),
    }));
  }
}
