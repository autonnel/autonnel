import type { APIRoute } from "astro";
import { requireFeature, ForbiddenError } from "@/modules/identity/application/principal-resolution";
import { toFeatureKey } from "@/modules/identity/domain/feature-key";
import { makeOrderDashboardQuery } from "@/composition/order-fulfillment-deps";
import { makeTags } from "@/composition/make-tags";
import { tagChips } from "@/lib/tags/filter";
import { csvCell } from "@/lib/utils/csv";
import { parseOrderListFilters } from "@/lib/dashboard/orders-helpers";

const ORDERS = toFeatureKey("ORDERS");
const BOM = "\uFEFF";
const HEADERS = ["Created At", "Order #", "Status", "Customer", "Amount", "Currency", "Tracking #", "Domain", "Tags"];

export const GET: APIRoute = async ({ url, locals }) => {
  try {
    requireFeature(ORDERS);
  } catch (err) {
    if (err instanceof ForbiddenError)
      return new Response(JSON.stringify({ error: "Forbidden" }), {
        status: 403,
        headers: { "content-type": "application/json" },
      });
    throw err;
  }

  const filters = parseOrderListFilters(url.searchParams);

  const [items, defaultKey] = await Promise.all([makeOrderDashboardQuery(locals).forExport(filters), makeTags().defaultKey()]);
  const rows = items.map((o) =>
    [
      o.createdAt.replace("T", " ").replace(/\.\d+Z$/, ""),
      o.orderNumber,
      o.status,
      o.customerName ? `${o.customerName} <${o.customerEmail}>` : o.customerEmail,
      (o.capturedTotalMinor / 100).toFixed(2),
      o.currencyCode,
      o.trackingNumber ?? "",
      o.storefrontHost ?? "",
      tagChips(o.attributes ?? {}, defaultKey).join(", "),
    ].map(csvCell).join(","),
  );
  const csv = BOM + [HEADERS.join(","), ...rows].join("\n");

  return new Response(csv, {
    status: 200,
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="orders_export.csv"`,
    },
  });
};
