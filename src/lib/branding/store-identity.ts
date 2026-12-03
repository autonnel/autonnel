import { getBrandingLogo, getDefaultCdnUrl, getSiteTimezone } from '@/lib/config/keys';
import { PrismaDomainRepository } from '@/lib/repositories/domain.repository';
import { resolveEmailTransport } from '@/lib/email/domain-transport';
import { findTenantDomain } from './domain-identity';

export interface Brand {
  host: string | null;
  storeName: string;
  logoUrl: string | null;
  faviconUrl: string | null;
}

// The brand a visitor or sale belongs to. A bound host uses its own Domain values. No host (admin
// surfaces, deployment-wide alerts) uses the primary domain. An unbound host uses the primary domain
// for mail about a sale, but `unbound: 'neutral'` (storefront responses) is named after the host itself,
// so a stray host never presents itself as one of the brands. Logo and favicon never borrow from another
// domain; a domain without a store name is named after its host. The legacy branding.logo key only
// applies before any domain exists (the domain backfill moves it onto the primary domain).
export async function resolveBrand(host?: string | null, opts: { unbound?: 'primary' | 'neutral' } = {}): Promise<Brand> {
  return (await resolveBrandAndDomain(host, opts.unbound ?? 'primary')).brand;
}

async function resolveBrandAndDomain(host: string | null | undefined, unbound: 'primary' | 'neutral') {
  const [saleDomain, primary] = await Promise.all([
    findTenantDomain(host),
    new PrismaDomainRepository().getPrimary(),
  ]);
  const neutral = unbound === 'neutral' && Boolean(host) && !saleDomain;
  const domain = neutral ? null : saleDomain ?? primary;
  const legacyLogo = !domain && !neutral && !primary ? (await getBrandingLogo())?.url ?? null : null;
  const brand: Brand = {
    host: domain?.host ?? null,
    storeName: domain?.storeName ?? domain?.host ?? (neutral ? host ?? '' : ''),
    logoUrl: domain?.logoUrl ?? legacyLogo,
    faviconUrl: domain?.faviconUrl ?? null,
  };
  return { brand, saleDomain };
}

export interface StoreIdentity {
  storeName: string;
  storeUrl: string;
  storeEmail: string;
  storeLogo: string;
  timeZone: string;
}

// Store identity injected into transactional email templates (order lifecycle and recall).
// Missing values resolve to '' so templates degrade gracefully.
export async function loadStoreIdentity(host?: string | null): Promise<StoreIdentity> {
  const [{ brand, saleDomain }, cdnUrl, tenantTransport, timeZone] = await Promise.all([
    resolveBrandAndDomain(host, 'primary'),
    getDefaultCdnUrl(),
    resolveEmailTransport(null),
    getSiteTimezone(),
  ]);

  return {
    storeName: brand.storeName,
    storeUrl: brand.host ? `https://${brand.host}` : (cdnUrl ?? ''),
    storeEmail: saleDomain?.fromEmail ?? tenantTransport?.sender?.fromEmail ?? '',
    storeLogo: brand.logoUrl ?? '',
    timeZone: saleDomain?.timeZone ?? timeZone,
  };
}
