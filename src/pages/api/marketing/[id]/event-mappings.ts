import type { APIRoute } from 'astro';
import { requireFeature } from '@/modules/identity/published/principal';
import { makeAcquisitionAds } from '@/composition/make-acquisition-ads';
import { createAdsDepsForRequest } from '@/composition/make-ads-deps';
import {
  INTERNAL_TRIGGERS,
  type InternalTrigger,
  type MappingRule,
} from '@/modules/acquisition-ads/domain/mapping/event-mapping-profile';
import { platformEventsFor } from '@/modules/acquisition-ads/domain/mapping/platform-events';

interface UiMapping {
  internalEvent: string;
  platformEvent: string;
}

const INTERNAL_EVENT_DEFS: Record<InternalTrigger, { label: string; description: string }> = {
  PageView: { label: 'Page View', description: 'Visitor viewed a page' },
  CheckoutView: { label: 'Checkout View', description: 'Visitor reached checkout' },
  InitiatePayment: { label: 'Initiate Payment', description: 'Visitor started payment' },
  Purchase: { label: 'Purchase', description: 'Order completed' },
};

const TRIGGER_SET = new Set<string>(INTERNAL_TRIGGERS);

export const GET: APIRoute = async ({ params, locals }) => {
  await requireFeature('MARKETING');
  const { id } = params;
  if (!id) {
    return new Response(JSON.stringify({ error: 'ID is required' }), { status: 400, headers: { 'content-type': 'application/json' } });
  }
  const deps = await createAdsDepsForRequest(locals);
  const ads = await makeAcquisitionAds(deps);
  const conn = await ads.connectionRepo.findById(id);
  if (!conn) {
    return new Response(JSON.stringify({ error: 'Not found' }), { status: 404, headers: { 'content-type': 'application/json' } });
  }
  const catalog = platformEventsFor(conn.platform);
  const ownDestinations = new Set(conn.destinations.map((d) => d.id));

  const profile = await ads.mappingRepo.findActive();
  const ownRules = (profile?.rules ?? []).filter((r) => ownDestinations.has(r.destinationId));
  const customMappings: UiMapping[] = ownRules
    .filter((r) => r.enabled)
    .map((r) => ({ internalEvent: r.trigger, platformEvent: r.platformEventName }));
  const toUi = (m: Partial<Record<InternalTrigger, string>>): UiMapping[] =>
    INTERNAL_TRIGGERS.filter((t) => m[t]).map((t) => ({ internalEvent: t, platformEvent: m[t]! }));

  const internalEvents = INTERNAL_TRIGGERS.map((trigger) => ({
    id: trigger,
    label: INTERNAL_EVENT_DEFS[trigger].label,
    description: INTERNAL_EVENT_DEFS[trigger].description,
  }));

  return new Response(JSON.stringify({
    supported: true,
    mappings: customMappings,
    customMappings,
    configured: ownRules.length > 0,
    defaults: toUi(catalog.defaults),
    suggested: toUi(catalog.suggested),
    internalEvents,
    platformEvents: catalog.events.map((id) => ({ id, label: id })),
  }), { status: 200, headers: { 'content-type': 'application/json' } });
};

export const PUT: APIRoute = async ({ params, request, locals }) => {
  await requireFeature('MARKETING');
  const { id } = params;
  if (!id) {
    return new Response(JSON.stringify({ error: 'ID is required' }), { status: 400, headers: { 'content-type': 'application/json' } });
  }
  let body: { mappings?: UiMapping[] };
  try {
    body = await request.json();
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON body' }), { status: 400, headers: { 'content-type': 'application/json' } });
  }
  if (!Array.isArray(body.mappings)) {
    return new Response(JSON.stringify({ error: 'mappings must be an array' }), { status: 400, headers: { 'content-type': 'application/json' } });
  }

  const deps = await createAdsDepsForRequest(locals);
  const ads = await makeAcquisitionAds(deps);
  const conn = await ads.connectionRepo.findById(id);
  if (!conn) {
    return new Response(JSON.stringify({ error: 'Not found' }), { status: 404, headers: { 'content-type': 'application/json' } });
  }

  const destination = conn.destinations.find((d) => d.isDefault) ?? conn.destinations[0];
  if (!destination) {
    return new Response(JSON.stringify({ error: 'connection has no destination' }), { status: 400, headers: { 'content-type': 'application/json' } });
  }

  const ownRules: MappingRule[] = body.mappings
    .filter((m) => TRIGGER_SET.has(m.internalEvent) && !!m.platformEvent)
    .map((m) => ({
      trigger: m.internalEvent as InternalTrigger,
      platformEventName: m.platformEvent,
      destinationId: destination.id,
      enabled: true,
    }));
  // The profile is shared by every connection: keep the other destinations' rules. An emptied list
  // is stored as a disabled marker so "configured with nothing" stays distinct from "never
  // configured" (which falls back to the Purchase default).
  const marker: MappingRule = { trigger: 'Purchase', platformEventName: '', destinationId: destination.id, enabled: false };
  const ownDestinations = new Set(conn.destinations.map((d) => d.id));
  const others = ((await ads.mappingRepo.findActive())?.rules ?? []).filter((r) => !ownDestinations.has(r.destinationId));
  const rules = [...others, ...(ownRules.length > 0 ? ownRules : [marker])];

  try {
    const result = await ads.configureMapping.configureMapping({ rules });
    return new Response(JSON.stringify({ mappings: body.mappings, version: result.version }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: err instanceof Error ? err.message : 'Failed to save event mappings' }), {
      status: 400,
      headers: { 'content-type': 'application/json' },
    });
  }
};
