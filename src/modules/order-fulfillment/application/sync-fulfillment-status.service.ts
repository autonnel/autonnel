import pLimit from "p-limit";
import { createLogger } from "@/lib/logger";
import type { Order } from "../domain/order";
import { OrderLifecycleState } from "../domain/order-lifecycle-state";
import { TrackingInfo } from "../domain/tracking-info";
import { normalizeBackendOrderNumber } from "../domain/value-objects";
import type {
  OrderRepositoryPort,
  BackendFulfillmentReaderPort,
  DomainEventPublisherPort,
  FulfillmentCronPort,
  OrderCursor,
} from "./ports";
import type { EmitLifecycleEmailService } from "./emit-lifecycle-email.service";

const logger = createLogger("OrderFulfillment:SyncFulfillmentStatus");
const PAGE_SIZE = 100;
const MAX_PER_SWEEP = 500;
const CONCURRENCY = 6;
// An order the backend never resolves (deleted upstream, or carrying a ref from a previous
// commerce provider) stays PAID forever and is re-polled on every tick, burning one upstream API
// call each time. Polling stops after this age: nothing that has not advanced in a month will.
export const MAX_SYNC_AGE_DAYS = 30;

function emptyTracking(): TrackingInfo {
  return TrackingInfo.of({});
}

export class SyncFulfillmentStatusService implements FulfillmentCronPort {
  constructor(
    private readonly repo: OrderRepositoryPort,
    private readonly reader: BackendFulfillmentReaderPort,
    private readonly publisher: DomainEventPublisherPort,
    private readonly email: EmitLifecycleEmailService,
  ) {}

  async sweep(): Promise<{ scanned: number; advanced: number }> {
    const limit = pLimit(CONCURRENCY);
    let cursor: OrderCursor | undefined;
    let scanned = 0;
    let advanced = 0;
    const createdAfter = new Date(Date.now() - MAX_SYNC_AGE_DAYS * 24 * 60 * 60 * 1000);

    while (scanned < MAX_PER_SWEEP) {
      const page = await this.repo.findPaidWithBackendRef(PAGE_SIZE, cursor, createdAfter);
      if (page.orders.length === 0) break;
      scanned += page.orders.length;

      const results = await Promise.all(
        page.orders.map((order) =>
          limit(async () => {
            try {
              return await this.pollOne(order);
            } catch (err) {
              // Backend read failures are transient; leave the order untouched for the next sweep.
              logger.warn("Fulfillment poll failed for order", { orderId: order.id, error: err });
              return false;
            }
          }),
        ),
      );
      advanced += results.filter(Boolean).length;

      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    return { scanned, advanced };
  }

  // Asked once per order (any answer, even "none", is stored); only a failed read is retried.
  private async readOrderNumber(order: Order, backendOrderRef: string): Promise<string | null> {
    if (order.backendOrderNumber !== null || !this.reader.readOrderNumber) return null;
    try {
      return normalizeBackendOrderNumber(await this.reader.readOrderNumber(backendOrderRef));
    } catch (err) {
      logger.warn("Backend order number read failed", { orderId: order.id, error: err });
      return null;
    }
  }

  private async pollOne(batchOrder: Order): Promise<boolean> {
    if (!batchOrder.backendOrderRef) return false;
    const ref = batchOrder.backendOrderRef.value;
    const result = await this.reader.readFulfillment(ref);
    const backendOrderNumber = await this.readOrderNumber(batchOrder, ref);
    if (backendOrderNumber !== null) await this.repo.recordBackendOrderNumber(batchOrder.id, backendOrderNumber);
    // Re-read after every backend call so a refund (or other update) that landed meanwhile is not
    // advanced or emailed from a stale snapshot; the repository save guard is the last line of defence.
    const order = (await this.repo.findById(batchOrder.id)) ?? batchOrder;
    const changed = order.applyFulfillment({
      backendStatus: result.status,
      tracking: result.tracking ?? order.tracking ?? emptyTracking(),
    });
    if (!changed) return false;
    await this.repo.save(order);
    await this.publisher.publishAll(order.pullEvents());
    await this.email.emit(
      order,
      order.state === OrderLifecycleState.DELIVERED ? "order.delivered" : "order.shipped",
    );
    return true;
  }
}
