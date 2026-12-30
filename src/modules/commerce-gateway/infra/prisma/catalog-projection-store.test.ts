import { describe, it, expect, vi } from "vitest";
import { PrismaCatalogProjectionStore } from "./catalog-projection-store";
import { CatalogProductView, CatalogVariantView } from "../../domain/catalog-projection";
import { ExternalRef } from "../../domain/value-objects/external-ref";
import { PresentmentPriceMap } from "../../domain/value-objects/presentment-price";
import { InventorySnapshot } from "../../domain/value-objects/inventory-snapshot";
import { Market } from "../../domain/value-objects/market";
import { Money } from "../../../shared-kernel/money";

vi.mock("../../../../lib/tenant/context", () => ({ getCurrentTenantId: () => "t1" }));

function variant(ref: string, sku: string, imageUrl?: string): CatalogVariantView {
  return CatalogVariantView.create({
    externalVariantRef: ExternalRef.of(ref),
    title: ref,
    sku,
    presentmentPrices: PresentmentPriceMap.from([{ market: Market.of("US", "USD"), price: Money.of(1999, "USD") }]),
    inventory: InventorySnapshot.of(5, "deny", new Date()),
    imageUrl,
  });
}

function product(variants: CatalogVariantView[]): CatalogProductView {
  return CatalogProductView.create({
    backendKind: "shopify",
    externalProductRef: ExternalRef.of("p1"),
    title: "P",
    status: "active",
    mediaRefs: ["https://img/1.jpg"],
    variants,
  });
}

function fakeDb() {
  const variants = new Map<string, Record<string, unknown>>();
  return {
    variants,
    catalogProductView: { upsert: vi.fn(async () => ({ id: "pv1" })) },
    catalogVariantView: {
      upsert: vi.fn(async ({ where, create, update }) => {
        const key = where.tenantId_externalVariantRef.externalVariantRef;
        variants.set(key, variants.has(key) ? { ...variants.get(key), ...update } : create);
      }),
    },
  };
}

describe("PrismaCatalogProjectionStore.upsertProducts", () => {
  it("adds variants created after the product was first synced and refreshes existing ones", async () => {
    const db = fakeDb();
    const store = new PrismaCatalogProjectionStore(db);

    await store.upsertProducts([product([variant("v1", "A")])]);
    await store.upsertProducts([product([variant("v1", "A2"), variant("v2", "B")])]);

    expect([...db.variants.keys()]).toEqual(["v1", "v2"]);
    expect(db.variants.get("v1")).toMatchObject({ sku: "A2", productViewId: "pv1", tenantId: "t1" });
    expect(db.variants.get("v2")).toMatchObject({ sku: "B", productViewId: "pv1" });
  });

  it("keeps variants that disappear from the backend", async () => {
    const db = fakeDb();
    const store = new PrismaCatalogProjectionStore(db);

    await store.upsertProducts([product([variant("v1", "A"), variant("v2", "B")])]);
    await store.upsertProducts([product([variant("v2", "B")])]);

    expect([...db.variants.keys()]).toEqual(["v1", "v2"]);
  });

  it("stores the variant image and clears it once the backend drops it", async () => {
    const db = fakeDb();
    const store = new PrismaCatalogProjectionStore(db);

    await store.upsertProducts([product([variant("v1", "A", "https://img/v1.jpg")])]);
    expect(db.variants.get("v1")).toMatchObject({ imageUrl: "https://img/v1.jpg" });

    await store.upsertProducts([product([variant("v1", "A")])]);
    expect(db.variants.get("v1")).toMatchObject({ imageUrl: null });
  });
});

describe("PrismaCatalogProjectionStore.findByProductRef", () => {
  it("restores the variant image", async () => {
    const row = {
      backendKind: "shopify",
      externalProductRef: "p1",
      title: "P",
      status: "active",
      mediaRefs: ["https://img/1.jpg"],
      deletedAtSource: null,
      variants: [
        { externalVariantRef: "v1", title: "V1", sku: null, imageUrl: "https://img/v1.jpg", presentmentPrices: [], inventoryAvailable: 1, inventoryPolicy: "deny", inventoryAsOf: new Date() },
      ],
    };
    const store = new PrismaCatalogProjectionStore({ catalogProductView: { findFirst: async () => row } });

    const found = await store.findByProductRef(ExternalRef.of("p1"));

    expect(found?.variants[0].imageUrl).toBe("https://img/v1.jpg");
  });
});
