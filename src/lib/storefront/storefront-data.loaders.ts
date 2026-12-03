import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { makeStorefrontCatalogReadSide } from '@/composition/make-commerce-gateway';
import { getCurrentTenantId } from '@/lib/tenant/context';
import { resolveBrand } from '@/lib/branding/store-identity';
import { findTenantDomain } from '@/lib/branding/domain-identity';
import { nextStepInWorkflow } from '@/lib/funnel-step-order';
import { createLogger } from '@/lib/logger';
import { loadPageHosts } from './sibling-hosts';
import { firstThankYouOnDomains, isCheckoutType } from './standalone-checkout';
import {
  getGlobalScriptsFromCache,
  setGlobalScriptsInCache,
  getFunnelScriptsFromCache,
  setFunnelScriptsInCache,
  type CachedScript,
  getFunnelContextFromCache,
  setFunnelContextInCache,
  type FunnelContextCacheData,
} from '@/lib/adapters/cache';

const logger = createLogger('Storefront');

type ImageMapEntry = { map: Record<string, string>; expiry: number };
const _imageMapCache = new Map<string, ImageMapEntry>();
const IMAGE_MAP_CACHE_TTL = 10 * 60 * 1000;

async function getProductImageMap(): Promise<Record<string, string> | null> {
  const tenantId = getCurrentTenantId();
  const cached = _imageMapCache.get(tenantId);
  if (cached && Date.now() < cached.expiry) {
    return cached.map;
  }
  try {
    const read = makeStorefrontCatalogReadSide();
    const { products } = await read.list({ limit: 100, offset: 0 });
    const map: Record<string, string> = {};
    for (const p of products) {
      if (!p.thumbnail) continue;
      map[p.ref] = p.thumbnail;
      for (const v of p.variants) {
        map[v.ref] = v.thumbnail || p.thumbnail;
      }
    }
    _imageMapCache.set(tenantId, { map, expiry: Date.now() + IMAGE_MAP_CACHE_TTL });
    return map;
  } catch (e) {
    logger.warn('Failed to build product image map', { error: e });
    return null;
  }
}

export interface TenantInfo {
  id: string;
  name: string | null;
  faviconUrl: string | null;
  logoUrl: string | null;
}

export interface PaymentConfigPublic {
  paypal: {
    clientId: string;
    merchantId?: string;
    mode: string;
    currency: string;
    enableCardFields: boolean;
  } | null;

  providers?: Record<string, Record<string, any>>;
  // Admin preview: methods are shown but checkout never starts.
  previewMode?: boolean;
}

export interface StorefrontScript {
  id: string;
  content: string;
  position: string;
  order: number;
}

export function extractScriptsFromHtml(html: string): {
  htmlWithoutScripts: string;
  scripts: string[];
} {
  const scripts: string[] = [];
  const scriptRegex = /<script[^>]*>[\s\S]*?<\/script>/gi;
  const htmlWithoutScripts = html.replace(scriptRegex, (match) => {
    scripts.push(match);
    return '';
  });
  return { htmlWithoutScripts, scripts };
}

// `host` is the storefront host of the request; it selects that domain's brand.
export async function getTenantInfo(host?: string | null): Promise<TenantInfo | null> {
  const brand = await resolveBrand(host, { unbound: host ? 'neutral' : 'primary' });
  return {
    id: getCurrentTenantId(),
    name: brand.storeName || null,
    faviconUrl: brand.faviconUrl,
    logoUrl: brand.logoUrl,
  };
}

export async function getFunnelContext(
  pageId: string,
  funnelIdFromQuery: string | null
): Promise<FunnelContextCacheData> {
  const tenantId = getCurrentTenantId();
  const hit = await getFunnelContextFromCache(tenantId, pageId, funnelIdFromQuery);
  if (hit) return hit;

  const result = await resolveFunnelStep(pageId, funnelIdFromQuery);
  await setFunnelContextInCache(tenantId, pageId, funnelIdFromQuery, result);
  return result;
}

// Host-independent on purpose: the CTA target is decided per request from nextHosts.
async function resolveFunnelStep(
  pageId: string,
  funnelIdFromQuery: string | null,
): Promise<FunnelContextCacheData> {
  const empty: FunnelContextCacheData = { nextSlug: null, nextHosts: [], funnelId: null, funnelPageType: null, stepIndex: 0 };
  const db = getTenantPrisma();

  const where = funnelIdFromQuery ? { id: funnelIdFromQuery } : {};
  const funnels = await db.funnel.findMany({ where, select: { id: true, steps: true } });

  for (const f of funnels) {
    const steps = Array.isArray(f.steps) ? (f.steps as Array<{ stepSlug?: string; pageId?: string }>) : [];
    if (!steps.some((s) => s?.pageId === pageId)) continue;

    // Resolve "next" by canonical workflow order (landing→checkout→upsell→thankyou), NOT raw array
    // order: an upsell appended after checkout would otherwise be skipped. Needs every step's page
    // type, so batch-load them once.
    const stepPageIds = steps.map((s) => s?.pageId).filter((id): id is string => !!id);
    const stepPages = await db.page.findMany({ where: { id: { in: stepPageIds } }, select: { id: true, type: true, slug: true } });
    const typeById = new Map(stepPages.map((p) => [p.id, p.type as string | null]));
    const slugById = new Map(stepPages.map((p) => [p.id, p.slug]));

    const { next, position } = nextStepInWorkflow(steps, typeById, pageId);
    const nextSlug = (next?.pageId && slugById.get(next.pageId)) || null;
    const nextHosts = nextSlug && next?.pageId ? ((await loadPageHosts([next.pageId])).get(next.pageId) ?? []) : [];

    return {
      nextSlug,
      nextHosts,
      funnelId: f.id,
      funnelPageType: typeById.get(pageId) ?? null,
      stepIndex: position,
    };
  }

  return funnelIdFromQuery ? empty : standaloneCheckoutStep(pageId, empty);
}

// A checkout page in no funnel continues to the first thank-you page on one of its own domains.
async function standaloneCheckoutStep(pageId: string, empty: FunnelContextCacheData): Promise<FunnelContextCacheData> {
  const db = getTenantPrisma();
  const ownDomains = await db.pageDomain.findMany({
    where: { pageId },
    select: { domainId: true, domain: { select: { host: true } }, page: { select: { type: true } } },
  });
  const pageType = ownDomains[0]?.page?.type;
  if (!isCheckoutType(pageType)) return empty;
  const thankYou = await firstThankYouOnDomains(db as never, ownDomains.map((d) => d.domainId));
  if (!thankYou) return empty;
  const ownHosts = new Set(ownDomains.map((d) => d.domain.host.toLowerCase()));
  const nextHosts = ((await loadPageHosts([thankYou.pageId])).get(thankYou.pageId) ?? []).filter((h) => ownHosts.has(h));
  return { nextSlug: thankYou.slug, nextHosts, funnelId: null, funnelPageType: pageType as string, stepIndex: 0 };
}

// Custom code belongs to a domain: `host` selects that domain's scripts, an unbound host gets none.
export async function getGlobalScripts(host?: string | null): Promise<{
  headScripts: StorefrontScript[];
  bodyStartScripts: StorefrontScript[];
  bodyEndScripts: StorefrontScript[];
}> {
  const tenantId = getCurrentTenantId();
  let rows: CachedScript[] | null = await getGlobalScriptsFromCache(tenantId);
  if (!rows) {
    const found = await getTenantPrisma().globalScript.findMany({
      where: { enabled: true },
      orderBy: { order: 'asc' },
    });
    rows = found.map((s: { id: string; content: string; position: string; order: number }) => ({
      id: s.id,
      content: s.content,
      position: s.position,
      order: s.order,
      domainId: (s as { domainId?: string | null }).domainId ?? null,
    }));
    await setGlobalScriptsInCache(tenantId, rows);
  }
  const domainId = rows.length > 0 ? (await findTenantDomain(host))?.id ?? null : null;
  const scripts: CachedScript[] = domainId === null ? [] : rows.filter((s) => s.domainId === domainId);
  return {
    headScripts: scripts.filter((s) => s.position === 'HEAD'),
    bodyStartScripts: scripts.filter((s) => s.position === 'BODY_START'),
    bodyEndScripts: scripts.filter((s) => s.position === 'BODY_END'),
  };
}

export async function getFunnelScripts(funnelId: string | null): Promise<{
  funnelHeadScripts: StorefrontScript[];
  funnelBodyStartScripts: StorefrontScript[];
  funnelBodyEndScripts: StorefrontScript[];
}> {
  const empty = { funnelHeadScripts: [], funnelBodyStartScripts: [], funnelBodyEndScripts: [] };
  if (!funnelId) return empty;

  let rows: CachedScript[] | null = await getFunnelScriptsFromCache(funnelId);
  if (!rows) {
    const found = await getTenantPrisma().funnelScript.findMany({
      where: { funnelId, isActive: true },
      orderBy: { order: 'asc' },
    });
    rows = found.map((s: { id: string; content: string; position: string; order: number }) => ({
      id: s.id,
      content: s.content,
      position: s.position,
      order: s.order,
    }));
    await setFunnelScriptsInCache(funnelId, rows);
  }
  const scripts: CachedScript[] = rows;

  return {
    funnelHeadScripts: scripts.filter((s) => s.position === 'HEAD'),
    funnelBodyStartScripts: scripts.filter((s) => s.position === 'BODY_START'),
    funnelBodyEndScripts: scripts.filter((s) => s.position === 'BODY_END'),
  };
}

export function extractProductCurrencyFromPuckData(puckData: any): string | null {
  if (!puckData) return null;

  function extractCurrency(sel: any): string | null {
    if (!sel) return null;
    if (!Array.isArray(sel) && sel.currency) return sel.currency;
    if (Array.isArray(sel) && sel[0]?.currency) return sel[0].currency;
    return null;
  }

  function scanComponents(components: any[], source: string): string | null {
    if (!Array.isArray(components)) return null;
    for (const comp of components) {
      if (comp.type === 'VariantSelector') {
        const currency = extractCurrency(comp.props?.selectedItems);
        if (currency) {
          logger.debug('Found product currency in puck data', { componentType: comp.type, source, currency });
          return currency;
        }
      }
      if (comp.props) {
        for (const [key, val] of Object.entries(comp.props)) {
          if (Array.isArray(val) && val.length > 0 && (val[0] as any)?.type && (val[0] as any)?.props) {
            const fromSlot = scanComponents(val, `${source} > ${comp.type}.${key}`);
            if (fromSlot) return fromSlot;
          }
        }
      }
    }
    return null;
  }

  const fromContent = scanComponents(puckData.content, 'content');
  if (fromContent) return fromContent;

  if (puckData.zones) {
    for (const zoneKey of Object.keys(puckData.zones)) {
      const fromZone = scanComponents(puckData.zones[zoneKey], `zone:${zoneKey}`);
      if (fromZone) return fromZone;
    }
  }

  logger.debug('No product currency found in puck data');
  return null;
}

// The methods of the accounts bound to `domainId`; an unbound host (null) has none.
export async function getPaymentConfig(pageType: string, domainId: string | null): Promise<PaymentConfigPublic> {
  const config: PaymentConfigPublic = { paypal: null, providers: {} };

  if ((pageType !== 'CHECKOUT' && pageType !== 'UPSELL') || !domainId) {
    return config;
  }

  const { resolveDomainAccounts } = await import('@/lib/payments/resolve-account');
  const { getProviderByDbKey } = await import('@/lib/adapters/payment/registry');
  await import('@/lib/adapters/payment/providers');

  for (const account of await resolveDomainAccounts(domainId)) {
    const registration = getProviderByDbKey(account.provider);
    if (!registration || !registration.getPublicConfig) continue;

    const publicConfig = registration.getPublicConfig(account.config, account.config);
    if (publicConfig) {
      config.providers![registration.paymentMethod] = publicConfig;
      if (registration.paymentMethod === 'paypal') {
        config.paypal = publicConfig as any;
      }
    }
  }

  return config;
}

export { getProductImageMap };
