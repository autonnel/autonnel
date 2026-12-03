import { describe, it, expect, vi } from 'vitest';
import { Money } from '@/modules/shared-kernel/money';
import { ExternalRef } from '@/modules/shared-kernel/external-ref';
import { FunnelSession } from '../domain/funnel-session';
import { AttributionSnapshot } from '../domain/value-objects/attribution-snapshot';
import { FunnelSnapshotRef, StepSlug } from '../domain/value-objects/funnel-snapshot-ref';
import { OfferLineItem } from '../domain/value-objects/offer-line-item';
import { PriceSnapshot } from '../domain/value-objects/price-snapshot';
import { CheckoutAssemblyService } from '../domain/services/checkout-assembly-service';
import { refreshStaleCartPrices } from './refresh-cart-prices';

const MAX_AGE = 300_000;
const addedAt = new Date('2026-11-10T00:24:53Z');
const submittedAt = new Date('2026-11-10T00:30:36Z');

function sessionWithLine(priceMinor: number, at: Date) {
  const session = FunnelSession.start({
    sessionId: 'sess_1', tenantId: 'default', snapshotRef: FunnelSnapshotRef.of('fn_1', 1),
    stepSlugs: [StepSlug.of('checkout')], attribution: AttributionSnapshot.empty('sess_1'), entryStep: StepSlug.of('checkout'),
    market: { countryCode: 'US', currencyCode: 'USD' },
  });
  session.addLine(OfferLineItem.create({
    variantExternalId: ExternalRef.of('v1'), title: 'Gel', quantity: 2,
    unitPrice: PriceSnapshot.create(Money.of(priceMinor, 'USD'), at),
  }));
  return session;
}

function catalogAt(priceMinor: number, sellable = true) {
  return { resolve: vi.fn(async () => [{ variantExternalId: 'v1', title: 'Gel', unitPriceMinor: priceMinor, currencyCode: 'USD', sellable }]) };
}

describe('refreshStaleCartPrices', () => {
  it('leaves fresh lines alone without hitting the catalog', async () => {
    const session = sessionWithLine(4495, submittedAt);
    const catalog = catalogAt(4495);
    expect(await refreshStaleCartPrices(session, catalog as any, submittedAt, MAX_AGE)).toEqual({ refreshed: false, priceChanged: false });
    expect(catalog.resolve).not.toHaveBeenCalled();
  });

  it('re-stamps a stale line with an unchanged price so the checkout can be assembled', async () => {
    const session = sessionWithLine(4495, addedAt);
    expect(() => new CheckoutAssemblyService().assemble({ session, buyer: {} as any, coupon: null, now: submittedAt, maxPriceAgeMs: MAX_AGE })).toThrow(/stale/);

    const result = await refreshStaleCartPrices(session, catalogAt(4495) as any, submittedAt, MAX_AGE);
    expect(result).toEqual({ refreshed: true, priceChanged: false });
    const { capturedTotal } = new CheckoutAssemblyService().assemble({ session, buyer: {} as any, coupon: null, now: submittedAt, maxPriceAgeMs: MAX_AGE });
    expect(capturedTotal.amountMinor).toBe(8990);
    expect(session.cart.lines[0].quantity).toBe(2);
  });

  it('stores the new price but reports a change', async () => {
    const session = sessionWithLine(4495, addedAt);
    const result = await refreshStaleCartPrices(session, catalogAt(3995) as any, submittedAt, MAX_AGE);
    expect(result).toEqual({ refreshed: true, priceChanged: true });
    expect(session.cart.lines[0].lineTotal().amountMinor).toBe(7990);
  });

  it('keeps the stale line when the variant is no longer sellable', async () => {
    const session = sessionWithLine(4495, addedAt);
    const result = await refreshStaleCartPrices(session, catalogAt(4495, false) as any, submittedAt, MAX_AGE);
    expect(result).toEqual({ refreshed: false, priceChanged: false });
    expect(session.cart.lines[0].unitPrice.capturedAt).toEqual(addedAt);
  });
});
