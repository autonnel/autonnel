import type { CheckoutGuardInput } from '../../../lib/plugins/types';
import { normalizeGuardEmail } from '../../../lib/checkout/run-checkout-guards';

function str(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

type Snapshot = { buyer?: { channel?: unknown; normalized?: unknown }; visitorId?: unknown; host?: unknown; funnelId?: unknown };

function asSnapshot(snapshot: unknown): Snapshot {
  return (snapshot && typeof snapshot === 'object' ? snapshot : {}) as Snapshot;
}

export function guardFieldsFromSnapshot(snapshot: unknown): Pick<CheckoutGuardInput, 'email' | 'visitorId' | 'host' | 'funnelId'> {
  const snap = asSnapshot(snapshot);
  const email = snap.buyer?.channel === 'email' ? normalizeGuardEmail(str(snap.buyer.normalized)) : null;
  return { email, visitorId: str(snap.visitorId), host: str(snap.host), funnelId: str(snap.funnelId) };
}

export function snapshotBuyerNormalized(snapshot: unknown): string | null {
  return str(asSnapshot(snapshot).buyer?.normalized);
}
