import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ShopRegionListDto } from "@/contracts/shop";

const describeCapabilities = vi.fn();
const makeReadSide = vi.fn();
const readSellingMarkets = vi.fn();

vi.mock("@/composition/make-commerce-gateway", () => ({
  makeCommerceGatewayReadSide: () => makeReadSide(),
  readSellingMarkets: () => readSellingMarkets(),
}));

import { GET } from "./regions";

async function call(): Promise<ShopRegionListDto> {
  const request = new Request("https://shop.test/api/shop/regions");
  const res = await (GET as any)({ request, params: {}, locals: {} });
  return res.json();
}

beforeEach(() => {
  describeCapabilities.mockReset();
  describeCapabilities.mockRejectedValue(new Error("no backend"));
  makeReadSide.mockReset();
  makeReadSide.mockResolvedValue({ describeCapabilities });
  readSellingMarkets.mockReset();
  readSellingMarkets.mockResolvedValue(null);
});

describe("GET /api/shop/regions", () => {
  it("lists the default currency first, then every sellable backend market", async () => {
    readSellingMarkets.mockResolvedValue([
      { currencyCode: "EUR", countryCode: "DE" },
      { currencyCode: "USD", countryCode: "US" },
      { currencyCode: "RON", countryCode: "RO" },
      { currencyCode: "JPY", countryCode: "JP" },
    ]);
    const body = await call();
    expect(body.regions.map((r) => r.id)).toEqual(["USD", "EUR", "RON"]);
    expect(body.regions[0]).toMatchObject({ id: "USD", currencyCode: "USD", countries: [] });
    expect(body.supportsMultiCurrency).toBe(true);
  });

  it("lists only the default currency when the backend cannot report markets", async () => {
    const body = await call();
    expect(body.regions.map((r) => r.id)).toEqual(["USD"]);
    expect(body.supportsMultiCurrency).toBe(false);
  });

  it("lists only the default currency when the markets read fails", async () => {
    readSellingMarkets.mockRejectedValue(new Error("upstream down"));
    const body = await call();
    expect(body.regions.map((r) => r.id)).toEqual(["USD"]);
  });

  it("prefers backend capability flags for supportsMultiCurrency when available", async () => {
    describeCapabilities.mockResolvedValue({ upstreamFlags: () => ({ supportsMultiCurrency: true }) });
    const body = await call();
    expect(body.supportsMultiCurrency).toBe(true);
  });
});
