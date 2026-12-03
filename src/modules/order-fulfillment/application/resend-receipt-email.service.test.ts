import { describe, it, expect, vi } from "vitest";
import { Money } from "@/modules/shared-kernel/money";
import { Order } from "../domain/order";
import { OfferLineSnapshot, CustomerSnapshot } from "../domain/value-objects";
import { EmitLifecycleEmailService } from "./emit-lifecycle-email.service";
import { ResendReceiptEmailService } from "./resend-receipt-email.service";
import type { BrandingInfoPort, OrderRepositoryPort } from "./ports";

const branding: BrandingInfoPort = {
  load: async () => ({ storeName: "Acme", storeUrl: "", storeEmail: "", storeLogo: "", timeZone: "UTC" }),
};

const order = Order.createFromPaidSale({
  id: "ord_1",
  orderNumber: "1001",
  saleRef: "sale_1",
  capturedTotal: Money.of(1000, "USD"),
  checkoutLanguage: null,
  lines: [
    OfferLineSnapshot.of({
      externalRef: "v1",
      title: "Widget",
      quantity: 1,
      unitPrice: Money.of(1000, "USD"),
      lineTotal: Money.of(1000, "USD"),
    }),
  ],
  customer: CustomerSnapshot.of({ email: "a@b.co" }),
});

describe("ResendReceiptEmailService", () => {
  it("uses a fresh idempotency key per resend so it never dedupes to the original receipt", async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const email = new EmitLifecycleEmailService({ send }, async () => true, branding);
    const repo = { findById: async () => order } as unknown as OrderRepositoryPort;
    const svc = new ResendReceiptEmailService(repo, email);

    await svc.execute("ord_1");
    await svc.execute("ord_1");

    const keys = send.mock.calls.map((c) => c[0].idempotencyKey as string);
    expect(keys[0]).toMatch(/^order:ord_1:order\.receipt:resend:/);
    expect(keys[0]).not.toBe(keys[1]);
    expect(keys).not.toContain("order:ord_1:order.receipt");
  });
});
