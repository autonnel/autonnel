import { defineRoute, ApiError } from "@/lib/api/define-route";
import { Money } from "@/modules/shared-kernel/money";
import type { RefundKind } from "@/modules/payments/domain/value-objects";
import { RefundRetryMismatchError } from "@/modules/payments/domain/errors";
import { makePaymentsRefund } from "@/composition/make-payments";

export const POST = defineRoute(
  "POST /api/order/:orderId/refund",
  { feature: "ORDERS_REFUND" },
  async ({ input }) => {
    if (!input?.intentId || !input?.kind) throw new ApiError(400, "intentId and kind are required");
    if (!input.idempotencyKey) throw new ApiError(400, "idempotencyKey is required. Reload the page and try again.");
    try {
      return await makePaymentsRefund().refund({
        intentId: input.intentId,
        kind: input.kind as RefundKind,
        fixedAmount:
          input.fixedAmountMinor != null
            ? Money.of(input.fixedAmountMinor, input.currencyCode ?? "USD")
            : undefined,
        percentage: input.percentage,
        reason: input.reason,
        idempotencyKey: input.idempotencyKey,
        chargeRef: input.chargeRef,
      });
    } catch (err) {
      if (err instanceof RefundRetryMismatchError) throw new ApiError(409, err.message);
      throw err;
    }
  },
);
