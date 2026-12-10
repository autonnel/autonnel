import type { FetchFn } from "./shopify-graphql-client";
import { createLogger } from "@/lib/logger";

const logger = createLogger("ShopifyClientCredentials");

export const SHOPIFY_TOKEN_CACHE_KEY = "ecommerce.shopify_token";
const REFRESH_MARGIN_MS = 10 * 60 * 1000;

export interface ShopifyAppCredentials {
  shopDomain: string;
  clientId: string;
  clientSecret: string;
}

interface CachedToken {
  shopDomain: string;
  clientId: string;
  accessToken: string;
  expiresAt: number;
}

export interface TokenCacheStore {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
}

const ERROR_HINTS: Record<string, string> = {
  shop_not_permitted:
    "Shopify refused the client credentials for this store. Create the app from this store's admin (Settings → Apps → Develop apps → Build apps in Dev Dashboard) so the app and the store are in the same organization.",
  app_not_installed: "The app is not installed on this store. In the Dev Dashboard, open the app and click Install app.",
  invalid_client: "Shopify rejected the Client ID or Client secret.",
  application_cannot_be_found: "Shopify found no app with this Client ID. Copy it again from the app's Settings in the Dev Dashboard.",
};

export class ShopifyTokenError extends Error {
  constructor(message: string, readonly code: string | null) {
    super(message);
    this.name = "ShopifyTokenError";
  }
}

export async function requestClientCredentialsToken(
  app: ShopifyAppCredentials,
  fetchFn: FetchFn = (input, init) => fetch(input, init),
  now = Date.now(),
): Promise<CachedToken> {
  let response: Response;
  try {
    response = await fetchFn(`https://${app.shopDomain}/admin/oauth/access_token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      redirect: "manual",
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: app.clientId,
        client_secret: app.clientSecret,
      }).toString(),
    });
  } catch (error) {
    logger.warn("Shopify token request failed", { shopDomain: app.shopDomain, error });
    throw new ShopifyTokenError(`Could not reach ${app.shopDomain}.`, null);
  }

  if (response.status >= 300 && response.status < 400) {
    throw new ShopifyTokenError(
      `${app.shopDomain} is not the store's current .myshopify.com domain. Copy it from Settings → Domains in the Shopify admin.`,
      null,
    );
  }

  const body = (await response.json().catch(() => null)) as
    | { access_token?: string; expires_in?: number; error?: string; error_description?: string }
    | null;
  if (!response.ok || !body?.access_token) {
    const code = typeof body?.error === "string" ? body.error : null;
    const hint = (code && ERROR_HINTS[code]) || body?.error_description || `Shopify token request failed (HTTP ${response.status}).`;
    throw new ShopifyTokenError(hint, code);
  }
  const expiresIn = typeof body.expires_in === "number" && body.expires_in > 0 ? body.expires_in : 86399;
  return {
    shopDomain: app.shopDomain,
    clientId: app.clientId,
    accessToken: body.access_token,
    expiresAt: now + expiresIn * 1000,
  };
}

function isUsable(cached: unknown, app: ShopifyAppCredentials, now: number): cached is CachedToken {
  if (!cached || typeof cached !== "object") return false;
  const c = cached as Partial<CachedToken>;
  return (
    c.shopDomain === app.shopDomain &&
    c.clientId === app.clientId &&
    typeof c.accessToken === "string" &&
    typeof c.expiresAt === "number" &&
    c.expiresAt - now > REFRESH_MARGIN_MS
  );
}

// Client credentials tokens last 24 hours and Shopify issues a fresh one on every request, so
// concurrent refreshes are harmless: the last writer's token is cached and the others stay valid.
export async function resolveClientCredentialsToken(
  app: ShopifyAppCredentials,
  store: TokenCacheStore,
  fetchFn?: FetchFn,
  now = Date.now(),
): Promise<string> {
  const cached = await store.get(SHOPIFY_TOKEN_CACHE_KEY);
  if (isUsable(cached, app, now)) return cached.accessToken;
  const fresh = await requestClientCredentialsToken(app, fetchFn, now);
  await store.set(SHOPIFY_TOKEN_CACHE_KEY, fresh);
  return fresh.accessToken;
}
