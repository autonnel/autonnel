import { describe, it, expect, vi } from "vitest";
import { Money } from "@/modules/shared-kernel/money";
import { Order } from "../domain/order";
import { OfferLineSnapshot, CustomerSnapshot, BackendOrderRef, RefundRecordRef } from "../domain/value-objects";
import { FulfillmentStatus } from "../domain/fulfillment-status";
import { TrackingInfo } from "../domain/tracking-info";
import { SyncFulfillmentStatusService, MAX_SYNC_AGE_DAYS } from "./sync-fulfillment-status.service";
import { MarkOrderDeliveredService } from "./mark-order-delivered.service";
import type {
  OrderRepositoryPort,
  BackendFulfillmentReaderPort,
  DomainEventPublisherPort,
  BrandingInfoPort,
} from "./ports";
import { EmitLifecycleEmailService } from "./emit-lifecycle-email.service";

const branding: BrandingInfoPort = {
  load: async () => ({ storeName: "S", storeUrl: "https://s.test", storeEmail: "s@s.test", storeLogo: "", timeZone: "UTC" }),
};

function paidOrder(backendRef = "gid://shopify/Order/1") {
  const o = Order.createFromPaidSale({
    id: "ord_1",
    orderNumber: "1001",
    saleRef: "sale_1",
    capturedTotal: Money.of(10000, "USD"),
    lines: [
      OfferLineSnapshot.of({
        externalRef: "v1",
        title: "Item",
        quantity: 1,
        unitPrice: Money.of(10000, "USD"),
        lineTotal: Money.of(10000, "USD"),
      }),
    ],
    customer: CustomerSnapshot.of({ email: "a@b.co" }),
    backendOrderRef: BackendOrderRef.of(backendRef),
  });
  o.pullEvents();
  return o;
}

function withBackendOrderNumber(backendOrderNumber: string) {
  const o = paidOrder();
  return Order.rehydrate({
    id: o.id, orderNumber: o.orderNumber, saleRef: o.saleRef, capturedTotal: o.capturedTotal, lines: [...o.lines],
    customer: o.customer, state: o.state, refunds: [], backendOrderRef: o.backendOrderRef, backendOrderNumber,
  });
}

function harness(order: Order, backend: { status: FulfillmentStatus; tracking?: TrackingInfo; backendOrderNumber?: string }) {
  const saved: Order[] = [];
  const recorded: Array<[string, string]> = [];
  const repo: OrderRepositoryPort = {
    findBySaleRef: async () => order,
    findById: async () => order,
    findPaidWithBackendRef: async () => ({ orders: [order], nextCursor: null }),
    save: async (o) => { saved.push(o); },
    recordBackendOrderNumber: async (id, value) => { recorded.push([id, value]); },
  };
  const reader: BackendFulfillmentReaderPort = {
    readFulfillment: async () => ({ status: backend.status, tracking: backend.tracking }),
    readOrderNumber: vi.fn(async () => backend.backendOrderNumber ?? null),
  };
  const published: string[] = [];
  const publisher: DomainEventPublisherPort = {
    publishAll: async (evs) => { published.push(...evs.map((e) => e.type)); },
  };
  const send = vi.fn().mockResolvedValue(undefined);
  const email = new EmitLifecycleEmailService({ send }, async () => true, branding);
  return { repo, reader, publisher, email, saved, recorded, published, send };
}

describe("SyncFulfillmentStatusService", () => {
  it("advances PAID → SHIPPED on in_transit + tracking, emits shipped email", async () => {
    const order = paidOrder();
    const h = harness(order, {
      status: FulfillmentStatus.IN_TRANSIT,
      tracking: TrackingInfo.of({ carrier: "ups", trackingNumber: "1Z" }),
    });
    const svc = new SyncFulfillmentStatusService(h.repo, h.reader, h.publisher, h.email);

    const result = await svc.sweep();

    expect(result).toEqual({ scanned: 1, advanced: 1 });
    expect(h.saved[0]!.state).toBe("SHIPPED");
    expect(h.published).toEqual(["OrderShipped"]);
    expect(h.send.mock.calls[0]![0].templateKey).toBe("order.shipped");
  });

  it("does not save or email when backend status is unknown", async () => {
    const order = paidOrder();
    const h = harness(order, { status: FulfillmentStatus.UNKNOWN });
    const svc = new SyncFulfillmentStatusService(h.repo, h.reader, h.publisher, h.email);

    const result = await svc.sweep();

    expect(result).toEqual({ scanned: 1, advanced: 0 });
    expect(h.saved).toHaveLength(0);
    expect(h.send).not.toHaveBeenCalled();
  });

  it("records a newly learned backend order number with a narrow write, never a full save", async () => {
    const order = paidOrder();
    const h = harness(order, { status: FulfillmentStatus.UNFULFILLED, backendOrderNumber: "#1015" });
    const svc = new SyncFulfillmentStatusService(h.repo, h.reader, h.publisher, h.email);

    const result = await svc.sweep();

    expect(result).toEqual({ scanned: 1, advanced: 0 });
    expect(h.recorded).toEqual([["ord_1", "1015"]]);
    expect(h.saved).toHaveLength(0);
    expect(h.published).toEqual([]);
    expect(h.send).not.toHaveBeenCalled();
  });

  it("does not revert a field changed concurrently while the backend was being read", async () => {
    const h = harness(paidOrder(), {
      status: FulfillmentStatus.IN_TRANSIT,
      tracking: TrackingInfo.of({ carrier: "ups", trackingNumber: "1Z" }),
    });
    // findById returns a snapshot of the row as it is at call time.
    let persistedNote: string | null = null;
    h.repo.findById = async () => {
      const o = paidOrder();
      o.setNote(persistedNote);
      return o;
    };
    // An operator note lands while the backend calls are in flight.
    h.reader.readOrderNumber = vi.fn(async () => {
      persistedNote = "call before delivery";
      return "1015";
    });

    await new SyncFulfillmentStatusService(h.repo, h.reader, h.publisher, h.email).sweep();

    expect(h.saved).toHaveLength(1);
    expect(h.saved[0]!.note).toBe("call before delivery");
    expect(h.recorded).toEqual([["ord_1", "1015"]]);
  });

  it("does not ask the backend when the number is already known", async () => {
    const known = withBackendOrderNumber("1015");
    const h = harness(known, { status: FulfillmentStatus.UNFULFILLED, backendOrderNumber: "1015" });
    await new SyncFulfillmentStatusService(h.repo, h.reader, h.publisher, h.email).sweep();
    expect(h.reader.readOrderNumber).not.toHaveBeenCalled();
    expect(h.recorded).toEqual([]);
    expect(h.saved).toHaveLength(0);
  });

  it("marks a backend that answers without a number so it is not asked again", async () => {
    const h = harness(paidOrder(), { status: FulfillmentStatus.UNFULFILLED });
    await new SyncFulfillmentStatusService(h.repo, h.reader, h.publisher, h.email).sweep();
    expect(h.recorded).toEqual([["ord_1", ""]]);

    const answered = withBackendOrderNumber("");
    const h2 = harness(answered, { status: FulfillmentStatus.UNFULFILLED });
    await new SyncFulfillmentStatusService(h2.repo, h2.reader, h2.publisher, h2.email).sweep();
    expect(h2.reader.readOrderNumber).not.toHaveBeenCalled();
  });

  it("keeps polling fulfilment and retries later when the order number read fails", async () => {
    const order = paidOrder();
    const h = harness(order, {
      status: FulfillmentStatus.IN_TRANSIT,
      tracking: TrackingInfo.of({ carrier: "ups", trackingNumber: "1Z" }),
    });
    h.reader.readOrderNumber = vi.fn(async () => { throw new Error("backend down"); });
    const result = await new SyncFulfillmentStatusService(h.repo, h.reader, h.publisher, h.email).sweep();
    expect(result).toEqual({ scanned: 1, advanced: 1 });
    expect(h.recorded).toEqual([]);
    expect(h.saved[0]!.state).toBe("SHIPPED");
  });

  it("does not advance, save, or email when the order was refunded since the page query", async () => {
    const stalePaid = paidOrder();
    const refunded = paidOrder();
    refunded.recordRefund(RefundRecordRef.of({ transactionId: "rf_1", amount: Money.of(10000, "USD") }));
    refunded.pullEvents();
    expect(refunded.state).toBe("REFUNDED");

    const saved: Order[] = [];
    const repo: OrderRepositoryPort = {
      findBySaleRef: async () => refunded,
      findById: async () => refunded,
      findPaidWithBackendRef: async () => ({ orders: [stalePaid], nextCursor: null }),
      save: async (o) => { saved.push(o); },
      recordBackendOrderNumber: async () => {},
    };
    const reader: BackendFulfillmentReaderPort = {
      readFulfillment: async () => ({
        status: FulfillmentStatus.IN_TRANSIT,
        tracking: TrackingInfo.of({ carrier: "ups", trackingNumber: "1Z" }),
      }),
    };
    const published: string[] = [];
    const publisher: DomainEventPublisherPort = {
      publishAll: async (evs) => { published.push(...evs.map((e) => e.type)); },
    };
    const send = vi.fn().mockResolvedValue(undefined);
    const email = new EmitLifecycleEmailService({ send }, async () => true, branding);
    const svc = new SyncFulfillmentStatusService(repo, reader, publisher, email);

    const result = await svc.sweep();

    expect(result).toEqual({ scanned: 1, advanced: 0 });
    expect(saved).toHaveLength(0);
    expect(published).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("SyncFulfillmentStatusService pagination & concurrency", () => {
  it("walks pages via the cursor until nextCursor is null and counts every page", async () => {
    const o1 = paidOrder("gid://shopify/Order/1");
    const o2 = paidOrder("gid://shopify/Order/2");
    const cursorSeen: Array<{ updatedAt: Date; id: string } | undefined> = [];
    const repo: OrderRepositoryPort = {
      findBySaleRef: async () => o1,
      findById: async () => o1,
      findPaidWithBackendRef: async (_limit, after) => {
        cursorSeen.push(after);
        if (!after) return { orders: [o1], nextCursor: { updatedAt: new Date(1000), id: "ord_1" } };
        return { orders: [o2], nextCursor: null };
      },
      save: async () => {},
      recordBackendOrderNumber: async () => {},
    };
    const reader: BackendFulfillmentReaderPort = {
      readFulfillment: async () => ({ status: FulfillmentStatus.UNKNOWN, tracking: undefined }),
    };
    const publisher: DomainEventPublisherPort = { publishAll: async () => {} };
    const email = new EmitLifecycleEmailService({ send: vi.fn() }, async () => true, branding);
    const svc = new SyncFulfillmentStatusService(repo, reader, publisher, email);

    const result = await svc.sweep();

    expect(result.scanned).toBe(2);
    expect(cursorSeen).toEqual([undefined, { updatedAt: new Date(1000), id: "ord_1" }]);
  });

  it("caps in-flight reads at the concurrency bound", async () => {
    const orders = Array.from({ length: 30 }, (_, i) => paidOrder(`gid://shopify/Order/${i}`));
    const repo: OrderRepositoryPort = {
      findBySaleRef: async () => orders[0]!,
      findById: async () => orders[0]!,
      findPaidWithBackendRef: async (_limit, after) =>
        after ? { orders: [], nextCursor: null } : { orders, nextCursor: null },
      save: async () => {},
      recordBackendOrderNumber: async () => {},
    };
    let inFlight = 0;
    let peak = 0;
    const reader: BackendFulfillmentReaderPort = {
      readFulfillment: async () => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        await new Promise((r) => setTimeout(r, 5));
        inFlight--;
        return { status: FulfillmentStatus.UNKNOWN, tracking: undefined };
      },
    };
    const publisher: DomainEventPublisherPort = { publishAll: async () => {} };
    const email = new EmitLifecycleEmailService({ send: vi.fn() }, async () => true, branding);
    const svc = new SyncFulfillmentStatusService(repo, reader, publisher, email);

    const result = await svc.sweep();

    expect(result.scanned).toBe(30);
    expect(peak).toBeLessThanOrEqual(6);
    expect(peak).toBeGreaterThan(1);
  });
});

describe("MarkOrderDeliveredService", () => {
  it("advances PAID → DELIVERED and emits delivered email", async () => {
    const order = paidOrder();
    const h = harness(order, { status: FulfillmentStatus.UNKNOWN });
    const svc = new MarkOrderDeliveredService(h.repo, h.publisher, h.email);

    const out = await svc.execute("ord_1");

    expect(out).toEqual({ changed: true, state: "DELIVERED" });
    expect(h.send.mock.calls[0]![0].templateKey).toBe("order.delivered");
  });
});

describe("SyncFulfillmentStatusService — age cutoff", () => {
  it("bounds the sweep to orders young enough to still advance", async () => {
    let captured: Date | undefined;
    const repo = {
      findPaidWithBackendRef: async (_l: number, _c: unknown, createdAfter?: Date) => {
        captured = createdAfter;
        return { orders: [], nextCursor: null };
      },
      findById: async () => null,
      save: async () => {},
      recordBackendOrderNumber: async () => {},
      findBySaleRef: async () => null,
    } as never;
    const svc = new SyncFulfillmentStatusService(
      repo,
      { readFulfillment: async () => ({ status: "unfulfilled", tracking: undefined }) } as never,
      { publish: async () => {} } as never,
      { emit: async () => {} } as never,
    );

    await svc.sweep();

    expect(captured).toBeInstanceOf(Date);
    const ageDays = (Date.now() - captured!.getTime()) / (24 * 60 * 60 * 1000);
    expect(Math.round(ageDays)).toBe(MAX_SYNC_AGE_DAYS);
  });
});
