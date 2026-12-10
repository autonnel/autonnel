import { describe, it, expect, vi } from "vitest";
import {
  requestClientCredentialsToken,
  resolveClientCredentialsToken,
  ShopifyTokenError,
  SHOPIFY_TOKEN_CACHE_KEY,
  type TokenCacheStore,
} from "./client-credentials";

const APP = { shopDomain: "s.myshopify.com", clientId: "cid", clientSecret: "secret" };
const NOW = 1_800_000_000_000;

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function memoryStore(initial?: unknown): TokenCacheStore & { value: unknown } {
  const store = {
    value: initial,
    async get(key: string) {
      expect(key).toBe(SHOPIFY_TOKEN_CACHE_KEY);
      return store.value;
    },
    async set(_key: string, value: unknown) {
      store.value = value;
    },
  };
  return store;
}

describe("requestClientCredentialsToken", () => {
  it("posts the client credentials grant to the shop token endpoint", async () => {
    const fetchFn = vi.fn(async () => jsonResponse(200, { access_token: "shpat_new", scope: "read_products", expires_in: 86399 }));
    const token = await requestClientCredentialsToken(APP, fetchFn, NOW);

    expect(token).toEqual({ shopDomain: "s.myshopify.com", clientId: "cid", accessToken: "shpat_new", expiresAt: NOW + 86399_000 });
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://s.myshopify.com/admin/oauth/access_token");
    expect(init.method).toBe("POST");
    expect(Object.fromEntries(new URLSearchParams(String(init.body)))).toEqual({
      grant_type: "client_credentials",
      client_id: "cid",
      client_secret: "secret",
    });
  });

  it("turns shop_not_permitted into an actionable message", async () => {
    const fetchFn = vi.fn(async () => jsonResponse(400, { error: "shop_not_permitted", error_description: "Client credentials cannot be performed on this shop." }));
    const error = await requestClientCredentialsToken(APP, fetchFn, NOW).catch((e) => e);
    expect(error).toBeInstanceOf(ShopifyTokenError);
    expect(error.code).toBe("shop_not_permitted");
    expect(error.message).toContain("same organization");
  });

  it("falls back to the Shopify description for unknown errors", async () => {
    const fetchFn = vi.fn(async () => jsonResponse(400, { error: "weird", error_description: "Something odd" }));
    await expect(requestClientCredentialsToken(APP, fetchFn, NOW)).rejects.toThrow("Something odd");
  });

  it("explains an unknown client ID", async () => {
    const fetchFn = vi.fn(async () => jsonResponse(400, { error: "application_cannot_be_found", error_description: "Could not find Shopify API application with api_key x" }));
    await expect(requestClientCredentialsToken(APP, fetchFn, NOW)).rejects.toThrow("no app with this Client ID");
  });

  it("does not follow a redirect and blames the store domain", async () => {
    const fetchFn = vi.fn(async () => new Response(null, { status: 301, headers: { Location: "https://other.myshopify.com/admin/oauth/access_token" } }));
    await expect(requestClientCredentialsToken(APP, fetchFn, NOW)).rejects.toThrow("not the store's current .myshopify.com domain");
    expect((fetchFn.mock.calls[0] as unknown as [string, RequestInit])[1].redirect).toBe("manual");
  });

  it("reports an unreachable shop", async () => {
    const fetchFn = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    await expect(requestClientCredentialsToken(APP, fetchFn, NOW)).rejects.toThrow("Could not reach s.myshopify.com.");
  });
});

describe("resolveClientCredentialsToken", () => {
  it("reuses a cached token that is not close to expiry", async () => {
    const store = memoryStore({ shopDomain: "s.myshopify.com", clientId: "cid", accessToken: "cached", expiresAt: NOW + 60 * 60_000 });
    const fetchFn = vi.fn();
    await expect(resolveClientCredentialsToken(APP, store, fetchFn, NOW)).resolves.toBe("cached");
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("requests and caches a new token when the cached one expires within 10 minutes", async () => {
    const store = memoryStore({ shopDomain: "s.myshopify.com", clientId: "cid", accessToken: "old", expiresAt: NOW + 5 * 60_000 });
    const fetchFn = vi.fn(async () => jsonResponse(200, { access_token: "fresh", expires_in: 86399 }));
    await expect(resolveClientCredentialsToken(APP, store, fetchFn, NOW)).resolves.toBe("fresh");
    expect(store.value).toMatchObject({ accessToken: "fresh", clientId: "cid", shopDomain: "s.myshopify.com" });
  });

  it("ignores a cached token issued for another app or store", async () => {
    const store = memoryStore({ shopDomain: "other.myshopify.com", clientId: "cid", accessToken: "foreign", expiresAt: NOW + 20 * 3600_000 });
    const fetchFn = vi.fn(async () => jsonResponse(200, { access_token: "fresh", expires_in: 86399 }));
    await expect(resolveClientCredentialsToken(APP, store, fetchFn, NOW)).resolves.toBe("fresh");
  });
});
