import { defineRoute } from "@/lib/api/define-route";
import { makeOrderDashboardQuery } from "@/composition/order-fulfillment-deps";
import { parseOrderListFilters } from "@/lib/dashboard/orders-helpers";

export const GET = defineRoute("GET /api/order", { feature: "ORDERS" }, async ({ query, locals }) => {
  const page = Math.max(1, Number(query.get("page") ?? "1") || 1);
  const limit = Number(query.get("limit") ?? "30");

  const result = await makeOrderDashboardQuery(locals).list(parseOrderListFilters(query), page, limit);
  return {
    orders: result.items,
    total: result.total,
    page: result.page,
    limit: result.limit,
    totalPages: result.totalPages,
  };
});
