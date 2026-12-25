import { defineRoute } from "@/lib/api/define-route";
import { makeOrderFulfillment } from "@/composition/make-order-fulfillment";
import { buildOrderFulfillmentDeps } from "@/composition/order-fulfillment-deps";

export const GET = defineRoute("GET /api/order/tags", { feature: "ORDERS" }, async ({ locals }) => {
  const { orderTags } = makeOrderFulfillment(buildOrderFulfillmentDeps(locals));
  return { tags: await orderTags.list(), keys: await orderTags.keys(), groups: await orderTags.groups() };
});
