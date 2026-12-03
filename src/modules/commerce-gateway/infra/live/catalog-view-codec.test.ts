import { describe, it, expect } from "vitest";
import { encodeProduct, decodeProduct } from "./catalog-view-codec";
import { CatalogProductView, CatalogVariantView } from "../../domain/catalog-projection";
import { ExternalRef } from "../../domain/value-objects/external-ref";
import { PresentmentPriceMap } from "../../domain/value-objects/presentment-price";
import { InventorySnapshot } from "../../domain/value-objects/inventory-snapshot";

function variant(ref: string, imageUrl?: string): CatalogVariantView {
  return CatalogVariantView.create({
    externalVariantRef: ExternalRef.of(ref),
    title: ref,
    presentmentPrices: PresentmentPriceMap.from([]),
    inventory: InventorySnapshot.of(null, "unknown", new Date()),
    imageUrl,
  });
}

describe("catalog view codec", () => {
  it("round-trips variant images and keeps missing ones absent", () => {
    const product = CatalogProductView.create({
      backendKind: "shopify",
      externalProductRef: ExternalRef.of("p1"),
      title: "Tee",
      status: "active",
      mediaRefs: [],
      variants: [variant("v1", "https://cdn/v1.jpg"), variant("v2")],
    });
    const decoded = decodeProduct(JSON.parse(JSON.stringify(encodeProduct(product))));
    expect(decoded.variants.map((v) => v.imageUrl)).toEqual(["https://cdn/v1.jpg", undefined]);
  });
});
