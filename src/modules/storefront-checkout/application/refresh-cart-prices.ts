import { Money } from '@/modules/shared-kernel/money';
import { ExternalRef } from '@/modules/shared-kernel/external-ref';
import { FunnelSession } from '../domain/funnel-session';
import { OfferLineItem } from '../domain/value-objects/offer-line-item';
import { PriceSnapshot } from '../domain/value-objects/price-snapshot';
import type { CommerceCatalogReaderPort } from './ports/outbound';

export interface RefreshCartPricesResult {
  refreshed: boolean;
  priceChanged: boolean;
}

// A buyer who lingers on the checkout page outlives the snapshot taken at add-to-cart.
// Re-resolve those lines so an unchanged price can still be captured; a changed price is
// stored but reported, so the caller can refuse to charge an amount the buyer has not seen.
export async function refreshStaleCartPrices(
  session: FunnelSession,
  catalog: CommerceCatalogReaderPort,
  now: Date,
  maxAgeMs: number,
): Promise<RefreshCartPricesResult> {
  const lines = session.cart.lines;
  const stale = lines.filter((line) => line.unitPrice.isStaleAt(now, maxAgeMs));
  if (stale.length === 0) return { refreshed: false, priceChanged: false };

  const ids = [...new Set(stale.map((line) => line.variantExternalId.toString()))];
  const views = await catalog.resolve(ids, session.market);
  const byId = new Map(views.filter((view) => view.sellable).map((view) => [view.variantExternalId, view]));

  let refreshed = false;
  let priceChanged = false;
  const next = lines.map((line) => {
    if (!line.unitPrice.isStaleAt(now, maxAgeMs)) return line;
    const view = byId.get(line.variantExternalId.toString());
    if (!view) return line;
    const amount = Money.of(view.unitPriceMinor, view.currencyCode);
    const previous = line.unitPrice.amount;
    if (previous.amountMinor !== amount.amountMinor || previous.currencyCode !== amount.currencyCode) priceChanged = true;
    refreshed = true;
    return OfferLineItem.create({
      variantExternalId: ExternalRef.of(view.variantExternalId),
      title: view.title,
      quantity: line.quantity,
      unitPrice: PriceSnapshot.create(amount, now),
    });
  });

  if (refreshed) {
    session.clearLines();
    for (const line of next) session.addLine(line);
  }
  return { refreshed, priceChanged };
}
