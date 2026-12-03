import type { ReturnTargets } from './payment-request-context';
import type { FunnelContextCacheData } from '@/lib/adapters/cache';
import { stepPath } from '@/lib/storefront/next-step-href';

type ContextLookup = (pageId: string, funnelId: string | null) => Promise<FunnelContextCacheData>;

// The browser sends its next step with the payment; when it had none (no funnel context yet when the
// page loaded), the checkout page's current next step on this host is used instead of a fixed path.
export async function withServerNext(targets: ReturnTargets, host: string, lookup: ContextLookup): Promise<ReturnTargets> {
  if (targets.next || !targets.pageId) return targets;
  const ctx = await lookup(targets.pageId, targets.funnelId ?? null).catch(() => null);
  if (!ctx?.nextSlug || !ctx.nextHosts.includes(host)) return targets;
  return { ...targets, next: stepPath(ctx.nextSlug) };
}
