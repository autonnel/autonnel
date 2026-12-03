import { describe, it, expect, beforeEach } from "vitest";
import { setCache, getCache, buildPageCacheKeyById, buildFunnelContextCacheKey } from "./index";
import { MemoryCacheAdapter } from "./memory";
import {
  buildPageCacheKeyByHostSlug,
  buildPageMissCacheKeyByHost,
  invalidatePageHosts,
  invalidateTenantStorefrontCaches,
  buildFunnelRedirectCacheKey,
} from "./page-host-keys";

describe("page host cache keys", () => {
  beforeEach(() => {
    setCache(new MemoryCacheAdapter());
  });

  it("keys pages by tenant, lowercase host and slug under the page namespace", () => {
    expect(buildPageCacheKeyByHostSlug("t1", "Shop.A.com", "home")).toBe("page:t1:host:shop.a.com:slug:home");
    expect(buildPageMissCacheKeyByHost("t1", "shop.a.com", "home")).toBe("page:t1:host:shop.a.com:miss:home");
    expect(buildPageCacheKeyByHostSlug("t1", "a.com", "home")).not.toBe(buildPageCacheKeyByHostSlug("t1", "b.com", "home"));
  });

  // Payment keys (PayPal client id, Stripe publishable key) differ per domain. Rendered HTML is
  // no-store and payment config is loaded per request, so the only shared page cache must be host keyed.
  it("never shares a page cache entry between two hosts of the same page", () => {
    const a = buildPageCacheKeyByHostSlug("t1", "a.test", "checkout");
    const b = buildPageCacheKeyByHostSlug("t1", "b.test", "checkout");
    expect(a).not.toBe(b);
    expect(a).toContain(":host:a.test:");
    expect(b).toContain(":host:b.test:");
  });

  it("invalidatePageHosts drops the id key and every host key", async () => {
    const cache = getCache();
    const keys = [
      buildPageCacheKeyById("t1", "p1"),
      buildPageCacheKeyByHostSlug("t1", "a.com", "home"),
      buildPageMissCacheKeyByHost("t1", "a.com", "home"),
      buildPageCacheKeyByHostSlug("t1", "b.com", "home"),
    ];
    const kept = buildPageCacheKeyByHostSlug("t1", "c.com", "home");
    for (const k of [...keys, kept]) await cache.set(k, { x: 1 });

    await invalidatePageHosts("t1", "p1", "home", ["a.com", "B.com"]);

    for (const k of keys) expect(await cache.get(k)).toBeNull();
    expect(await cache.get(kept)).toEqual({ x: 1 });
  });

  it("invalidateTenantStorefrontCaches drops page, funnel context and /n redirect keys of that tenant only", async () => {
    const cache = getCache();
    const pageKey = buildPageCacheKeyByHostSlug("t1", "a.com", "home");
    const ctxKey = buildFunnelContextCacheKey("t1", "p1", null);
    const navKey = buildFunnelRedirectCacheKey("t1", "f1", "lp");
    const otherNav = buildFunnelRedirectCacheKey("t2", "f1", "lp");
    const otherPage = buildPageCacheKeyByHostSlug("t2", "a.com", "home");
    const otherCtx = buildFunnelContextCacheKey("t2", "p1", null);
    for (const k of [pageKey, ctxKey, navKey, otherPage, otherCtx, otherNav]) await cache.set(k, 1);

    await invalidateTenantStorefrontCaches("t1");

    expect(await cache.get(pageKey)).toBeNull();
    expect(await cache.get(ctxKey)).toBeNull();
    expect(await cache.get(navKey)).toBeNull();
    expect(await cache.get(otherNav)).toBe(1);
    expect(await cache.get(otherPage)).toBe(1);
    expect(await cache.get(otherCtx)).toBe(1);
  });
});
