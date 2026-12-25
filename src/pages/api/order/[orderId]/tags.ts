import { defineRoute, ApiError } from "@/lib/api/define-route";
import { makeOrderFulfillment } from "@/composition/make-order-fulfillment";
import { buildOrderFulfillmentDeps } from "@/composition/order-fulfillment-deps";
import { TagValidationError } from "@/lib/funnels/tags";

export const PUT = defineRoute("PUT /api/order/:orderId/tags", { feature: "ORDERS" }, async ({ params, input, locals }) => {
  const { orderTags } = makeOrderFulfillment(buildOrderFulfillmentDeps(locals));
  try {
    const out = input?.attributes !== undefined
      ? await orderTags.setAttributes(params.orderId!, input.attributes)
      : await orderTags.set(params.orderId!, input?.tags);
    if (out.state === "NOT_FOUND") throw new ApiError(404, "Order not found");
    return { tags: out.tags, attributes: out.attributes };
  } catch (err) {
    if (err instanceof TagValidationError) throw new ApiError(400, err.message);
    throw err;
  }
});
