import { resolveFunnelCtaLinksInPuckData } from '@/lib/puck/resolve-funnel-cta-links';
import { migratePuckData } from '@/components/builder/migrate-keys';
import { createLogger } from '@/lib/logger';
import { getGoogleMapsApiKey } from '@/lib/config/keys';
import {
  getTenantInfo,
  getFunnelContext,
  getGlobalScripts,
  getFunnelScripts,
  getPaymentConfig,
  extractScriptsFromHtml,
  extractProductCurrencyFromPuckData,
  type TenantInfo,
  type PaymentConfigPublic,
  type StorefrontScript,
} from './storefront-data.loaders';
import { findPublishedPageByHost, findPublishedPageById } from './find-page-by-host';
import { nextStepHref } from './next-step-href';
import { siblingHostsFor } from './sibling-hosts';
import { findTenantDomain } from '@/lib/branding/domain-identity';

const logger = createLogger('Storefront');

export interface StorefrontPageData {
  tenant: TenantInfo;
  page: any;
  puckData: any;
  resolvedPuckData: any;
  htmlContent: string;
  htmlScripts: string[];
  pageSettings: any;
  pageHeadContent: string;
  pageCssContent: string;
  pageBodyScripts: string;
  meta: any;
  pageTitle: string;
  pageDescription: string;
  funnelCtaUrl: string;
  /** Next-step hosts other than the request host, for cross-domain anid propagation. */
  siblingHosts: string[];
  funnelId: string | null;
  funnelPageType: string | null;
  stepIndex: number;
  paymentConfig: PaymentConfigPublic;
  headScripts: StorefrontScript[];
  bodyStartScripts: StorefrontScript[];
  bodyEndScripts: StorefrontScript[];
  funnelHeadScripts: StorefrontScript[];
  funnelBodyStartScripts: StorefrontScript[];
  funnelBodyEndScripts: StorefrontScript[];
  googleMapsApiKey: string;
}

export async function getStorefrontPageData(
  host: string,
  pageSlug: string,
  funnelIdFromQuery: string | null,
): Promise<StorefrontPageData | null> {
  return loadStorefrontPage(host, findPublishedPageByHost(host, pageSlug), funnelIdFromQuery);
}

// Published only and not domain-gated; the page renders on the current host.
export async function getStorefrontPageDataById(
  host: string,
  pageId: string,
  funnelIdFromQuery: string | null,
): Promise<StorefrontPageData | null> {
  return loadStorefrontPage(host, findPublishedPageById(pageId), funnelIdFromQuery);
}

async function loadStorefrontPage(
  host: string,
  pageLookup: Promise<any | null>,
  funnelIdFromQuery: string | null,
): Promise<StorefrontPageData | null> {
  const [tenant, page, scripts, googleMapsApiKey, domain] = await Promise.all([
    getTenantInfo(host),
    pageLookup,
    getGlobalScripts(host),
    getGoogleMapsApiKey(),
    findTenantDomain(host),
  ]);
  if (!tenant) return null;
  if (!page) return null;

  const puckData = migratePuckData(page.publishedData || page.draftData);
  const effectiveHtml = page.htmlContent;
  const effectiveSettings = page.settings;
  const pageSettings = (effectiveSettings as any) || {};
  const meta = (page.meta as any) || {};

  const [[funnelContext, funnelScripts], paymentConfig] = await Promise.all([
    getFunnelContext(page.id, funnelIdFromQuery).then(
      async (context) => [context, await getFunnelScripts(context.funnelId)] as const,
    ),
    getPaymentConfig(page.type, domain?.id ?? null),
  ]);

  const funnelCtaUrl = nextStepHref({ requestHost: host, ...funnelContext });
  const resolvedPuckData = resolveFunnelCtaLinksInPuckData(puckData, funnelCtaUrl);

  if (paymentConfig.paypal && puckData) {
    const productCurrency = extractProductCurrencyFromPuckData(puckData);
    logger.info('PayPal currency resolution', {
      configCurrency: paymentConfig.paypal.currency,
      productCurrency: productCurrency || 'none',
      pageType: page.type,
    });
    if (productCurrency) {
      paymentConfig.paypal.currency = productCurrency;
    }
  }

  const { htmlWithoutScripts, scripts: htmlScripts } = extractScriptsFromHtml(effectiveHtml || '');

  return {
    tenant,
    page,
    puckData,
    resolvedPuckData,
    htmlContent: htmlWithoutScripts,
    htmlScripts,
    pageSettings,
    pageHeadContent: pageSettings.headContent || '',
    pageCssContent: pageSettings.cssContent || '',
    pageBodyScripts: pageSettings.bodyScripts || '',
    meta,
    pageTitle: meta.title || page.name || tenant.name || '',
    pageDescription: meta.description || '',
    funnelCtaUrl,
    siblingHosts: siblingHostsFor(funnelContext.nextHosts, host),
    funnelId: funnelContext.funnelId,
    funnelPageType: funnelContext.funnelPageType,
    stepIndex: funnelContext.stepIndex,
    paymentConfig,
    headScripts: scripts.headScripts,
    bodyStartScripts: scripts.bodyStartScripts,
    bodyEndScripts: scripts.bodyEndScripts,
    funnelHeadScripts: funnelScripts.funnelHeadScripts,
    funnelBodyStartScripts: funnelScripts.funnelBodyStartScripts,
    funnelBodyEndScripts: funnelScripts.funnelBodyEndScripts,
    googleMapsApiKey: googleMapsApiKey || '',
  };
}
