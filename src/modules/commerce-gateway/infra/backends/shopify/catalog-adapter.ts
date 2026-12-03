import type { BackendCatalogPort, BackendCurrencyRates, CatalogPage, SellingMarket } from "../../../application/ports/outbound";
import { CatalogProductView } from "../../../domain/catalog-projection";
import { SyncCursor } from "../../../domain/value-objects/sync-cursor";
import { ExternalRef } from "../../../domain/value-objects/external-ref";
import { Market } from "../../../domain/value-objects/market";
import { CapabilityProfile } from "../../../domain/value-objects/capability-profile";
import { BackendError, BackendErrorClass } from "../../../domain/value-objects/backend-error";
import { ShopifyGraphqlClient } from "./shopify-graphql-client";
import { createLogger } from "@/lib/logger";
import { mapProduct, type ShopifyProductNode } from "./shopify-mappers";

const PRODUCTS_QUERY = `
query Products($cursor: String, $pageSize: Int!, $country: CountryCode!) {
  products(first: $pageSize, after: $cursor) {
    pageInfo { hasNextPage endCursor }
    nodes {
      id title status
      media(first: 5) { nodes { preview { image { url } } } }
      variants(first: 100) {
        nodes {
          id title sku inventoryQuantity inventoryPolicy
          inventoryItem { tracked }
          image { url }
          contextualPricing(context: { country: $country }) {
            price { amount currencyCode }
            compareAtPrice { amount currencyCode }
          }
        }
      }
    }
  }
}`;

interface ProductsResult {
  products: {
    pageInfo: { hasNextPage: boolean; endCursor: string | null };
    nodes: ShopifyProductNode[];
  };
}

const logger = createLogger("ShopifyCatalogAdapter");

const CURRENCY_RATES_QUERY = `
query CurrencyRates {
  currencyRates { baseCurrency rates { currencyCode rate } currencies }
}`;

interface CurrencyRatesResult {
  currencyRates?: {
    baseCurrency?: unknown;
    rates?: Array<{ currencyCode?: unknown; rate?: unknown }> | null;
    currencies?: unknown;
  } | null;
}

function parseCurrencyRates(data: CurrencyRatesResult | null | undefined): BackendCurrencyRates {
  const node = data?.currencyRates;
  if (!node || typeof node.baseCurrency !== "string" || !node.baseCurrency || !Array.isArray(node.rates)) {
    throw new Error("unexpected currencyRates response shape");
  }
  const rates: Record<string, number> = {};
  for (const r of node.rates) {
    const rate = Number(r?.rate);
    if (typeof r?.currencyCode !== "string" || !Number.isFinite(rate) || rate <= 0) continue;
    rates[r.currencyCode.toUpperCase()] = rate;
  }
  const parsed: BackendCurrencyRates = { baseCurrency: node.baseCurrency.toUpperCase(), rates };
  if (Array.isArray(node.currencies)) {
    parsed.currencies = node.currencies.filter((c): c is string => typeof c === "string" && !!c).map((c) => c.toUpperCase());
  }
  return parsed;
}

// `regions` is the 2024-01 shape; picocart implements the same operation.
const MARKETS_QUERY = `
query Markets {
  markets(first: 50) {
    nodes {
      enabled
      primary
      regions(first: 250) {
        nodes {
          ... on MarketRegionCountry { code currency { currencyCode } }
        }
      }
    }
  }
}`;

interface MarketsResult {
  markets?: {
    nodes?: Array<{
      enabled?: unknown;
      primary?: unknown;
      regions?: { nodes?: Array<{ code?: unknown; currency?: { currencyCode?: unknown } | null } | null> | null } | null;
    } | null> | null;
  } | null;
}

export function parseSellingMarkets(data: MarketsResult | null | undefined): SellingMarket[] {
  const nodes = data?.markets?.nodes;
  if (!Array.isArray(nodes)) throw new Error("unexpected markets response shape");
  const ordered = nodes
    .filter((m): m is NonNullable<typeof m> => !!m && m.enabled !== false)
    .sort((a, b) => Number(b.primary === true) - Number(a.primary === true));
  const byCurrency = new Map<string, string>();
  for (const market of ordered) {
    for (const region of market.regions?.nodes ?? []) {
      const country = region?.code;
      const currency = region?.currency?.currencyCode;
      if (typeof country !== "string" || typeof currency !== "string" || !country || !currency) continue;
      const code = currency.toUpperCase();
      if (!byCurrency.has(code)) byCurrency.set(code, country.toUpperCase());
    }
  }
  return [...byCurrency].map(([currencyCode, countryCode]) => ({ currencyCode, countryCode }));
}

interface GraphqlErrorEntry {
  message?: unknown;
  extensions?: { code?: unknown };
}

function graphqlErrors(vendorRaw: unknown): GraphqlErrorEntry[] {
  if (Array.isArray(vendorRaw)) return vendorRaw as GraphqlErrorEntry[];
  const errors = (vendorRaw as { errors?: unknown } | null)?.errors;
  return Array.isArray(errors) ? (errors as GraphqlErrorEntry[]) : [];
}

function isSchemaRejectionEntry(e: GraphqlErrorEntry): boolean {
  const message = typeof e?.message === "string" ? e.message : "";
  return (
    e?.extensions?.code === "undefinedField" ||
    /Field 'currencyRates' doesn't exist/.test(message) ||
    message === "Unsupported operation: CurrencyRates"
  );
}

// Missing `read_markets` scope, or a picocart that predates the operation.
function isMarketsUnavailableEntry(e: GraphqlErrorEntry): boolean {
  const message = typeof e?.message === "string" ? e.message : "";
  return (
    e?.extensions?.code === "ACCESS_DENIED" ||
    e?.extensions?.code === "undefinedField" ||
    /read_markets/.test(message) ||
    message === "Unsupported operation: Markets"
  );
}

function isMarketsUnavailable(err: unknown): boolean {
  if (!(err instanceof BackendError) || err.class !== BackendErrorClass.Validation) return false;
  const errors = graphqlErrors(err.vendorRaw);
  return errors.length > 0 && errors.every(isMarketsUnavailableEntry);
}

function isCurrencyRatesSchemaRejection(err: unknown): boolean {
  if (!(err instanceof BackendError) || err.class !== BackendErrorClass.Validation) return false;
  const errors = graphqlErrors(err.vendorRaw);
  return errors.length > 0 && errors.every(isSchemaRejectionEntry);
}

export class ShopifyCatalogAdapter implements BackendCatalogPort {
  constructor(
    private readonly client: ShopifyGraphqlClient,
    private readonly defaultCountry: string,
  ) {}

  async listProducts(cursor: SyncCursor, pageSize: number): Promise<CatalogPage> {
    const data = await this.client.query<ProductsResult>(PRODUCTS_QUERY, {
      cursor: cursor.isStart() ? null : cursor.value,
      pageSize,
      country: this.defaultCountry,
    });
    const now = new Date();
    return {
      products: data.products.nodes.map((n) => mapProduct(n, this.defaultCountry, now)),
      nextCursor: data.products.pageInfo.hasNextPage && data.products.pageInfo.endCursor
        ? SyncCursor.of(data.products.pageInfo.endCursor)
        : null,
    };
  }

  async getProduct(productRef: ExternalRef): Promise<CatalogProductView | null> {
    const page = await this.listProducts(SyncCursor.start(), 50);
    return page.products.find((p) => p.externalProductRef.equals(productRef)) ?? null;
  }

  async getVariants(productRef: ExternalRef): Promise<CatalogProductView | null> {
    return this.getProduct(productRef);
  }

  async contextualPrices(productRef: ExternalRef, _market: Market): Promise<CatalogProductView | null> {
    return this.getProduct(productRef);
  }

  async getInventory(variantRefs: ExternalRef[]): Promise<Map<string, number | null>> {
    const map = new Map<string, number | null>();
    for (const ref of variantRefs) map.set(ref.toString(), null);
    return map;
  }

  // picocart extension. Only a schema rejection (real Shopify, or a picocart without the
  // operation) means "no fixed rates"; every other failure, including resolver errors that
  // arrive as a 200 errors body, propagates so an outage is never mistaken for a single-currency store.
  async currencyRates(): Promise<BackendCurrencyRates | null> {
    try {
      return parseCurrencyRates(await this.client.query<CurrencyRatesResult>(CURRENCY_RATES_QUERY, {}));
    } catch (err) {
      if (isCurrencyRatesSchemaRejection(err)) return null;
      logger.warn("currencyRates read failed", { error: err });
      throw err;
    }
  }

  async sellingMarkets(): Promise<SellingMarket[] | null> {
    try {
      return parseSellingMarkets(await this.client.query<MarketsResult>(MARKETS_QUERY, {}));
    } catch (err) {
      if (isMarketsUnavailable(err)) {
        logger.warn("markets unavailable, selling the default market only", { error: err });
        return null;
      }
      throw err;
    }
  }

  describeCapabilities(): CapabilityProfile {
    return CapabilityProfile.of({
      supportsPresentmentPricing: true,
      supportsRealtimeInventory: true,
      supportsExternalPaidOrder: true,
      supportsWebhooks: true,
      handoffStrategy: "orderCreate",
    });
  }
}
