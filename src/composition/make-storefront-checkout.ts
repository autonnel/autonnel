import type { PrismaClient } from '@prisma/client';
import { EdgeKvSessionAdapter } from '@/modules/storefront-checkout/infra/edge-kv-session';
import { PrismaSessionStore, type CheckoutSessionDelegate } from '@/modules/storefront-checkout/infra/prisma/prisma-session-store';
import { PaymentCaptureClient, type PaymentIntentCommandPort } from '@/modules/storefront-checkout/infra/clients/payment-capture-client';
import { CommerceCatalogClient, type CatalogReadPort } from '@/modules/storefront-checkout/infra/clients/commerce-catalog-client';
import { type CommerceHandoffInboundPort } from '@/modules/storefront-checkout/infra/clients/commerce-handoff-client';
import { FunnelSnapshotClient, type PublicationReadPort } from '@/modules/storefront-checkout/infra/clients/funnel-snapshot-client';
import { CheckoutAssemblyService } from '@/modules/storefront-checkout/domain/services/checkout-assembly-service';
import { WebCryptoHashIdentityAdapter } from '@/modules/storefront-checkout/infra/web-crypto-hash-identity';
import { BuyerContact, Address } from '@/modules/storefront-checkout/domain/value-objects/buyer-contact';
import { ContactHandle } from '@/modules/storefront-checkout/domain/value-objects/contact-handle';
import { DEFERRED_CONTACT_EMAIL, deferredAddress } from '@/modules/storefront-checkout/domain/value-objects/deferred-contact';
import type { CaptureMethod, CouponRedemptionGuardPort, PaymentProviderChoice } from '@/modules/storefront-checkout/application/ports/outbound';
import type { SubmitCheckoutResult } from '@/modules/storefront-checkout/application/ports/inbound';
import { StartFunnelSessionService } from '@/modules/storefront-checkout/application/start-funnel-session-service';
import { RenderFunnelStepService } from '@/modules/storefront-checkout/application/render-funnel-step-service';
import { AddToCartService } from '@/modules/storefront-checkout/application/add-to-cart-service';
import { ApplyCouponService, type ApplyCouponDeps, type CouponDefinitionReader } from '@/modules/storefront-checkout/application/apply-coupon-service';
import { SubmitCheckoutService } from '@/modules/storefront-checkout/application/submit-checkout-service';
import { refreshStaleCartPrices } from '@/modules/storefront-checkout/application/refresh-cart-prices';
import type { FunnelSession } from '@/modules/storefront-checkout/domain/funnel-session';
import { AdvanceStepService } from '@/modules/storefront-checkout/application/advance-step-service';
import { ProcessOneClickUpsellService } from '@/modules/storefront-checkout/application/process-one-click-upsell-service';
import type { AttributionReaderPort, DomainEventPublisherPort, JobQueuePort, PaymentSnapshotReaderPort } from '@/modules/storefront-checkout/application/ports/outbound';
import { createLogger } from '@/lib/logger';

interface KvLike {
  get(k: string): Promise<string | null>;
  put(k: string, v: string, o?: { expirationTtl?: number }): Promise<void>;
  delete(k: string): Promise<void>;
}

export interface StorefrontCheckoutDeps {
  prisma: PrismaClient;
  kv: KvLike;
  tenantId: string;
  cookieSecret: string;
  paymentsPort: PaymentIntentCommandPort;
  catalogPort: CatalogReadPort;
  handoffPort: CommerceHandoffInboundPort;
  publicationPort: PublicationReadPort;
  eventPublisher: DomainEventPublisherPort;
  jobQueue: JobQueuePort;
  attributionPort: AttributionReaderPort;
  paymentSnapshots: PaymentSnapshotReaderPort;
  couponReader: CouponDefinitionReader;
  couponGuard: CouponRedemptionGuardPort;
  couponRates: ApplyCouponDeps['rates'];
  market: { countryCode: string; currencyCode: string };
  resolveMarket: (currency: string | null) => Promise<{ countryCode: string; currencyCode: string }>;
  sessionTtlSeconds: number;
  maxPriceAgeMs: number;
  hasher?: WebCryptoHashIdentityAdapter;
}

interface BuyerBody {
  fullName?: string;
  email?: string;
  phone?: string;
  address?: {
    line1: string;
    line2?: string;
    city: string;
    region?: string;
    countryCode: string;
    postalCode: string;
  };
}

async function buildBuyerContact(
  body: BuyerBody,
  hasher: WebCryptoHashIdentityAdapter,
  fallbackCountry: string,
): Promise<BuyerContact> {
  // Express buyers (PayPal) carry no email/phone at submit; defer with a placeholder, backfilled at capture.
  if (!body.email && !body.phone) {
    const hash = await hasher.hasherFor(DEFERRED_CONTACT_EMAIL);
    const handle = ContactHandle.fromEmail(DEFERRED_CONTACT_EMAIL, hash);
    const address = Address.create(deferredAddress(fallbackCountry));
    return BuyerContact.create({ fullName: body.fullName ?? '', handle, address });
  }
  const normalized = (body.email ?? body.phone ?? '').trim().toLowerCase();
  const hash = await hasher.hasherFor(normalized); // compute the digest once for the synchronous submit path
  const handle = body.email
    ? ContactHandle.fromEmail(body.email, hash)
    : ContactHandle.fromPhone(body.phone ?? '', hash);
  const address = Address.create(
    body.address ?? { line1: '', city: '', countryCode: fallbackCountry, postalCode: '' },
  );
  const phone = body.phone?.trim() || undefined;
  return BuyerContact.create({ fullName: body.fullName ?? '', handle, address, ...(phone ? { phone } : {}) });
}

// Pricing ignores the buyer; this synchronous placeholder lets the authoritative-total
// quote run without the async identity hashing that the submit path needs.
function deferredBuyerForQuote(fallbackCountry: string): BuyerContact {
  const handle = ContactHandle.fromEmail(DEFERRED_CONTACT_EMAIL, () => 'quote');
  const address = Address.create(deferredAddress(fallbackCountry));
  return BuyerContact.create({ fullName: '', handle, address });
}

const logger = createLogger('StorefrontCheckout');

export function makeStorefrontCheckout(d: StorefrontCheckoutDeps) {
  const sessions = new PrismaSessionStore({
    db: d.prisma as unknown as { checkoutSession: CheckoutSessionDelegate },
    tenantId: d.tenantId,
    cookieSecret: d.cookieSecret,
    fallbackMarket: d.market,
    legacy: new EdgeKvSessionAdapter({ kv: d.kv, tenantId: d.tenantId, cookieSecret: d.cookieSecret, fallbackMarket: d.market }),
  });
  const payments = new PaymentCaptureClient(d.paymentsPort);
  const catalog = new CommerceCatalogClient(d.catalogPort);
  const snapshots = new FunnelSnapshotClient(d.publicationPort);
  const clock = () => new Date();
  const newId = () => crypto.randomUUID();
  const hasher = d.hasher ?? new WebCryptoHashIdentityAdapter();

  const assembly = new CheckoutAssemblyService();

  const refreshPricesOrThrow = async (session: FunnelSession) => {
    const { refreshed, priceChanged } = await refreshStaleCartPrices(session, catalog, clock(), d.maxPriceAgeMs);
    if (!refreshed) return;
    await sessions.store(session, d.sessionTtlSeconds);
    if (priceChanged) throw new Error('PriceSnapshot is stale; re-resolve before capture');
  };
  const submitService = new SubmitCheckoutService({ assembly, payments, publisher: d.eventPublisher, couponGuard: d.couponGuard, newSaleId: newId, clock, maxPriceAgeMs: d.maxPriceAgeMs });

  const submitCheckout = {
    async execute(input: { sessionId: string; buyer: BuyerBody; captureMethod: CaptureMethod; visitorId?: string | null; provider?: PaymentProviderChoice; locale?: string | null; host?: string | null }): Promise<SubmitCheckoutResult> {
      const session = await sessions.load(input.sessionId);
      if (!session) throw new Error('FunnelSession not found');
      await refreshPricesOrThrow(session);
      const buyer = await buildBuyerContact(input.buyer ?? {}, hasher, session.market.countryCode);
      const result = await submitService.execute({ session, buyer, coupon: session.cart.coupon, captureMethod: input.captureMethod, visitorId: input.visitorId ?? null, provider: input.provider, locale: input.locale ?? null, host: input.host ?? null });
      // The attached buyer and linked sale must survive for the one-click upsell. Awaited: the
      // request's DB connection is disposed once the response is sent.
      try {
        await sessions.store(session, d.sessionTtlSeconds);
      } catch (err) {
        logger.error('Session persist after submit failed', { sessionId: input.sessionId, error: err });
      }
      return result;
    },
  };

  // Server-authoritative checkout total: priced from the session's cart + applied coupon,
  // never from any client-supplied amount. Callers (e.g. the payment-intent endpoint) must
  // use this rather than trusting a request body amount.
  const quoteAuthoritativeTotal = {
    async execute(sessionId: string): Promise<{ amountMinor: number; currencyCode: string }> {
      const session = await sessions.load(sessionId);
      if (!session) throw new Error('FunnelSession not found');
      await refreshPricesOrThrow(session);
      const { capturedTotal } = assembly.assemble({
        session,
        buyer: deferredBuyerForQuote(session.market.countryCode),
        coupon: session.cart.coupon,
        now: clock(),
        maxPriceAgeMs: d.maxPriceAgeMs,
      });
      return { amountMinor: capturedTotal.amountMinor, currencyCode: capturedTotal.currencyCode };
    },
  };

  return {
    startSession: new StartFunnelSessionService({ snapshots, attribution: d.attributionPort, sessions, newSessionId: newId, ttlSeconds: d.sessionTtlSeconds, tenantId: d.tenantId, resolveMarket: d.resolveMarket }),
    renderStep: new RenderFunnelStepService({ snapshots, attribution: d.attributionPort, sessions, newSessionId: newId, ttlSeconds: d.sessionTtlSeconds, tenantId: d.tenantId, resolveMarket: d.resolveMarket }),
    addToCart: new AddToCartService({ sessions, catalog, clock, ttlSeconds: d.sessionTtlSeconds }),
    applyCoupon: new ApplyCouponService({ sessions, coupons: d.couponReader, rates: d.couponRates, ttlSeconds: d.sessionTtlSeconds }),
    submitCheckout,
    quoteAuthoritativeTotal,
    advanceStep: new AdvanceStepService({ sessions, ttlSeconds: d.sessionTtlSeconds }),
    oneClickUpsell: new ProcessOneClickUpsellService({ sessions, catalog, payments, publisher: d.eventPublisher, newSaleId: newId, clock }),
    sessions,
  };
}
