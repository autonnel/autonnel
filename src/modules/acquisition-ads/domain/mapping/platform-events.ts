import { canonicalAdPlatform, type AdPlatform } from '../value-objects/click-identifier';
import type { InternalTrigger, MappingRule } from './event-mapping-profile';

export interface PlatformEventCatalog {
  events: string[];
  // Pre-filled on a destination nobody has configured yet. Purchase only: the funnel-step triggers
  // fire on every visit, so they are opt-in.
  defaults: Partial<Record<InternalTrigger, string>>;
  suggested: Record<InternalTrigger, string>;
}

const META: PlatformEventCatalog = {
  events: ['PageView', 'ViewContent', 'AddToCart', 'InitiateCheckout', 'AddPaymentInfo', 'Purchase', 'Lead', 'CompleteRegistration'],
  defaults: { Purchase: 'Purchase' },
  suggested: { PageView: 'PageView', CheckoutView: 'InitiateCheckout', InitiatePayment: 'AddPaymentInfo', Purchase: 'Purchase' },
};

export const PLATFORM_EVENTS: Record<AdPlatform, PlatformEventCatalog> = {
  META,
  GOOGLE: META,
  TIKTOK: {
    events: ['ViewContent', 'AddToCart', 'InitiateCheckout', 'AddPaymentInfo', 'PlaceAnOrder', 'CompletePayment', 'ClickButton'],
    defaults: { Purchase: 'CompletePayment' },
    suggested: { PageView: 'ViewContent', CheckoutView: 'InitiateCheckout', InitiatePayment: 'AddPaymentInfo', Purchase: 'CompletePayment' },
  },
  // UET event actions are free-form; these are Microsoft's recommended retail names.
  BING: {
    events: ['page_view', 'view_item', 'add_to_cart', 'begin_checkout', 'add_payment_info', 'purchase'],
    defaults: { Purchase: 'purchase' },
    suggested: { PageView: 'page_view', CheckoutView: 'begin_checkout', InitiatePayment: 'add_payment_info', Purchase: 'purchase' },
  },
};

export function platformEventsFor(rawPlatform: string): PlatformEventCatalog {
  return PLATFORM_EVENTS[canonicalAdPlatform(rawPlatform)];
}

// A destination with any rule (enabled or a disabled marker) has been configured by the user and
// its rules are authoritative; only a never-configured destination falls back to the defaults.
export function defaultRulesForUnconfigured(input: {
  trigger: InternalTrigger;
  configuredDestinationIds: ReadonlySet<string>;
  destinations: ReadonlyArray<{ destinationId: string; platform: string }>;
}): MappingRule[] {
  const out: MappingRule[] = [];
  for (const d of input.destinations) {
    if (input.configuredDestinationIds.has(d.destinationId)) continue;
    const name = platformEventsFor(d.platform).defaults[input.trigger];
    if (name) out.push({ trigger: input.trigger, platformEventName: name, destinationId: d.destinationId, enabled: true });
  }
  return out;
}
