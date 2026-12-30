import type { APIRoute } from "astro";
import { requireFeature, ForbiddenError } from "@/modules/identity/application/principal-resolution";
import { toFeatureKey } from "@/modules/identity/domain/feature-key";
import { makeOrderDashboardQuery } from "@/composition/order-fulfillment-deps";
import type { OrderListItem } from "@/modules/order-fulfillment/application/order-dashboard-read-model";
import { makeTags } from "@/composition/make-tags";
import { tagChips } from "@/lib/tags/filter";
import { csvCell } from "@/lib/utils/csv";
import { loadCheckoutFacts, type CheckoutFacts } from "@/lib/dashboard/checkout-facts";
import { parseOrderListFilters } from "@/lib/dashboard/orders-helpers";

const ORDERS = toFeatureKey("ORDERS");
const BOM = "\uFEFF";
const HEADERS = ["Created At", "Order #", "Status", "Customer", "Amount", "Currency", "Tracking #", "Domain", "Tags", "User ID", "Products", "Country", "Error"];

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

  const defaultKey = await makeTags().defaultKey();
  let csv = BOM + HEADERS.join(",");
  // Not streamed: the request's database client is closed once the response is returned.
  for await (const items of makeOrderDashboardQuery(locals).forExport(filters)) {
    const facts = await loadCheckoutFacts(items).catch(() => new Map<string, CheckoutFacts>());
    for (const o of items) csv += "\n" + csvRow(o, facts.get(o.id), defaultKey);
  }

  return new Response(csv, {
    status: 200,
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="orders_export.csv"`,
    },
  });
};

function csvRow(o: OrderListItem, facts: CheckoutFacts | undefined, defaultKey: string): string {
  return [
    o.createdAt.replace("T", " ").replace(/\.\d+Z$/, ""),
    o.orderNumber,
    o.status,
    o.customerName && o.customerEmail ? `${o.customerName} <${o.customerEmail}>` : o.customerEmail || o.customerName || "",
    (o.capturedTotalMinor / 100).toFixed(2),
    o.currencyCode,
    o.trackingNumber ?? "",
    o.storefrontHost ?? "",
    tagChips(o.attributes ?? {}, defaultKey).join(", "),
    o.visitorId ?? "",
    (o.lines ?? []).map((l) => (l.quantity > 1 ? `${l.title} x ${l.quantity}` : l.title)).join("; "),
    facts?.country ?? "",
    facts?.error?.summary ?? "",
  ].map(csvCell).join(",");
}
