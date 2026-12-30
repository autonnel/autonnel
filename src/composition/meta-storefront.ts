import { createHash, randomInt } from 'node:crypto';
import { isIP } from 'node:net';
import { getClientIp } from '@/lib/api/client-ip';
import { readEnv } from '@/lib/runtime/env';
import { encryptCredentials } from '@/lib/services/credentials-crypto';
import { composePhone, dialCode } from '@/components/builder/blocks/phone-dial-codes';
import { snapshotBuyerPhone, type CheckoutSnapshot, type StorefrontMetaRequest } from '@/modules/storefront-checkout/application/checkout-snapshot';
import { isDeferredContactNormalized } from '@/modules/storefront-checkout/domain/value-objects/deferred-contact';
import type { MetaEventData, MetaMatch } from '@/modules/acquisition-ads/domain/value-objects/meta-event-data';

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function cookie(request: Request, name: string): string | undefined {
  const part = request.headers.get('cookie')?.split(';').map(v => v.trim()).find(v => v.startsWith(name + '='));
  return part?.slice(name.length + 1);
}

function metaRequest(request: Request, clientIp = getClientIp(request)): StorefrontMetaRequest | undefined {
  const consent = cookie(request, 'autonnel_ad_consent');
  if (consent === 'denied' || request.headers.get('sec-gpc') === '1') return { denied: true };
  if (consent !== 'granted' && readEnv('META_ADVANCED_MATCHING') !== 'true') return undefined;
  const fbp = cookie(request, '_fbp');
  const userAgent = request.headers.get('user-agent')?.trim().slice(0, 1024);
  const ip = isIP(clientIp) ? clientIp : undefined;
  let encryptedBrowser: string | undefined;
  if ((ip || userAgent) && readEnv('CREDENTIALS_ENCRYPTION_KEY')) {
    try {
      encryptedBrowser = encryptCredentials({ ip, userAgent });
    } catch {
      // Optional matching must never prevent payment.
    }
  }
  return { fbp: fbp && /^fb\.\d+\.\d{13}\.\d{1,25}$/.test(fbp) ? fbp : undefined, encryptedBrowser };
}

export function metaLanding(request: Request, hasClick: boolean, save: (fbp: string) => void) {
  const context = metaRequest(request);
  if (context && !context.denied && !context.fbp && hasClick) {
    const index = new URL(request.url).hostname.split('.').length - 1;
    context.fbp = `fb.${index}.${Date.now()}.${randomInt(1_000_000_000, 10_000_000_000)}`;
    save(context.fbp);
  }
  return context;
}

export function metaCheckoutRequest(request: Request, host: string, clientIp?: string) {
  const meta = metaRequest(request, clientIp);
  if (!meta || meta.denied) return meta;
  const ref = request.headers.get('referer');
  if (ref && URL.canParse(ref)) {
    const page = new URL(ref);
    if (page.host === host && /^https?:$/.test(page.protocol) && page.pathname.length <= 1024) {
      return { ...meta, sourceUrl: page.origin + page.pathname };
    }
  }
  return meta;
}

export function metaView(context: StorefrontMetaRequest | undefined, visitorId: string) {
  if (!context) return {};
  if (context.denied) return { metaConsent: 'DENIED' as const };
  return { metaConsent: 'GRANTED' as const, meta: { match: { ...context, hashes: { external_id: hash(visitorId) } } } };
}

function compact(value: unknown): string {
  return typeof value === 'string' ? value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '') : '';
}

function phoneDigits(raw: string, country: string): string {
  const digits = raw.replace(/\D/g, '');
  if (/^\s*\+/.test(raw)) return digits;
  if (digits.startsWith('00')) return digits.slice(2);
  if (!dialCode(country)) return '';
  if (dialCode(country) === '1' && digits.length === 11 && digits.startsWith('1')) return digits;
  return composePhone(country, digits).replace(/\D/g, '');
}

export function checkoutConversion(snapshot: CheckoutSnapshot, orderId?: string) {
  const { buyer, visitorId, metaRequest: context } = snapshot;
  const deferred = isDeferredContactNormalized(buyer.normalized);
  const address = buyer.address ?? {};
  const country = compact(address.countryCode);
  const email = !deferred && buyer.channel === 'email' ? buyer.normalized.trim().toLowerCase() : '';
  const phone = phoneDigits(snapshotBuyerPhone(buyer) ?? '', country.toUpperCase());
  const contactHandle = {
    ...(email && { emailSha256: hash(email) }),
    ...(/^[1-9]\d{6,14}$/.test(phone) && { phoneSha256: hash(phone) }),
  };
  const meta: MetaEventData = {};
  if (orderId) meta.orderId = orderId;
  const items = (snapshot.lines ?? []).filter(l => l.variantExternalId && l.quantity > 0 && l.unitPriceMinor >= 0);
  if (items.length) meta.items = items.map(l => ({ id: l.variantExternalId, quantity: l.quantity, itemPriceMinor: l.unitPriceMinor }));
  if (context && !context.denied) {
    const hashes: NonNullable<MetaMatch['hashes']> = {};
    if (visitorId) hashes.external_id = hash(visitorId);
    if (!deferred) {
      const parts = (buyer.fullName ?? '').trim().split(/\s+/);
      const postal = compact(address.postalCode);
      const fields = {
        fn: compact(parts[0]), ln: parts.length > 1 ? compact(parts.at(-1)) : '',
        ct: compact(address.city), st: compact(address.region),
        zp: country === 'us' ? postal.slice(0, 5) : postal,
        country: country.length === 2 ? country : '',
      };
      for (const [key, value] of Object.entries(fields)) {
        if (value) hashes[key as keyof typeof fields] = hash(value);
      }
    }
    meta.match = { hashes, fbp: context.fbp, encryptedBrowser: context.encryptedBrowser };
  }
  return {
    contactHandle: Object.keys(contactHandle).length ? contactHandle : undefined,
    sourceUrl: context?.sourceUrl ?? (snapshot.host ? `https://${snapshot.host}/` : undefined),
    meta,
    metaConsent: !context ? undefined : context.denied ? 'DENIED' as const : 'GRANTED' as const,
  };
}
