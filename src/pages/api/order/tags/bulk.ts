import { defineRoute, ApiError } from "@/lib/api/define-route";
import { makeOrderFulfillment } from "@/composition/make-order-fulfillment";
import { buildOrderFulfillmentDeps } from "@/composition/order-fulfillment-deps";
import { TagValidationError } from "@/lib/funnels/tags";

export const POST = defineRoute("POST /api/order/tags/bulk", { feature: "ORDERS" }, async ({ input, locals }) => {
  const { orderTags } = makeOrderFulfillment(buildOrderFulfillmentDeps(locals));
  try {
    return await orderTags.bulk(input ?? {});
  } catch (err) {
    if (err instanceof TagValidationError) throw new ApiError(400, err.message);
    throw err;
  }
});
