import { z } from "zod";
import type { APIContext } from "astro";
import { makeOrderDashboardQuery, buildOrderFulfillmentDeps } from "@/composition/order-fulfillment-deps";
import { makeOrderFulfillment } from "@/composition/make-order-fulfillment";
import { loadStatsData } from "@/composition/analytics/make-stats";
import { convertDateRangeToUtc } from "@/lib/utils";
import { McpConflictError, McpNotFoundError, McpRequestError } from "../tool-errors";
import {
  normalizeDomainFilter,
  type OrderListFilters,
  type OrderStatusKey,
} from "@/modules/order-fulfillment/application/order-dashboard-read-model";
import type { AnyMcpToolDefinition, McpToolContext } from "../tool-definition";

const ORDER_STATUSES = [
  "PENDING",
  "PAID",
  "SHIPPED",
  "DELIVERED",
  "PARTIALLY_REFUNDED",
  "REFUNDED",
] as const;

const DAY_MS = 86_400_000;
const DEFAULT_LOOKBACK_DAYS = 30;

// McpToolContext.locals is intentionally `unknown` so the tool table stays free of Astro
// types; both order-fulfillment-deps factories below only use this to type an ignored
// parameter, so the cast at the call site carries no behavioral risk.
type Locals = APIContext["locals"];

function assertOneTagInput(input: { tags?: string[]; attributes?: Record<string, string[]> }): void {
  if ((input.tags === undefined) === (input.attributes === undefined)) throw new McpRequestError("Send either tags or attributes.");
}

function isoDate(d: Date) {
  return d.toISOString().split("T")[0];
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const INSTANT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

// A plain day covers that whole day in `timezone`; a timestamp carrying Z or an offset is an exact instant.
function isCalendarDay(value: string): boolean {
  const day = new Date(`${value}T00:00:00Z`);
  return DAY_RE.test(value) && !Number.isNaN(day.getTime()) && isoDate(day) === value;
}

function statsBoundary(value: string, field: string, edge: "start" | "end", timezone: string): Date {
  let at: Date | undefined;
  if (isCalendarDay(value)) {
    const range = convertDateRangeToUtc(value, value, timezone);
    at = edge === "start" ? range.startDate : range.endDate;
  } else if (INSTANT_RE.test(value)) {
    at = new Date(value);
  }
  if (!at || Number.isNaN(at.getTime())) {
    throw new McpRequestError(
      `Invalid date for ${field}: "${value}". Use YYYY-MM-DD, or a timestamp with Z or an offset such as 2026-12-31T03:00:00Z.`,
    );
  }
  return at;
}

function assertValidTimezone(timezone: string): void {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
  } catch {
    throw new McpRequestError(`Invalid timezone: "${timezone}"`);
  }
}

export function reportingTools(): AnyMcpToolDefinition[] {
  return [
    {
      name: "list_orders",
      title: "List orders",
      description:
        "List orders including unpaid ones, with pagination. Filter by status, free-text search (order number or customer email), a created-at date range and domain (the storefront host the checkout was submitted on, e.g. \"shop.example.com\"; exact, case-insensitive match) and tags (a value, key:value, or key: for orders without that key; values of one key are alternatives, different keys must all match, case-insensitive; over REST repeat ?tags= or comma-join them). Each order carries storefrontHost: the brand domain it was placed on, null when unknown (older orders fall back to the host of their entry URL for display, but only orders that recorded a host match the domain filter). Amounts are converted from minor units assuming a 2-decimal currency.",
      requiredFeature: "ORDERS",
      writeAccess: false,
      // .strict() because the read model has no funnelId filter; a silently dropped
      // funnelId would look like it worked and return the whole tenant's orders.
      inputSchema: z
        .object({
          status: z.array(z.enum(ORDER_STATUSES)).optional(),
          search: z.string().optional(),
          startDate: z.string().optional(),
          endDate: z.string().optional(),
          domain: z.string().optional(),
          tags: z.array(z.string()).optional(),
          page: z.number().int().min(1).optional(),
          limit: z.number().int().min(1).optional(),
        })
        .strict(),
      async handler(input, ctx: McpToolContext) {
        const filters: OrderListFilters = {};
        if (input.status?.length) filters.status = input.status as OrderStatusKey[];
        if (input.search) filters.search = input.search;
        if (input.startDate) filters.dateFrom = input.startDate;
        if (input.endDate) filters.dateTo = input.endDate;
        const domain = normalizeDomainFilter(input.domain);
        if (domain) filters.domain = domain;
        const tags = (input.tags ?? []).flatMap((t: string) => t.split(",")).map((t: string) => t.trim()).filter(Boolean);
        if (tags.length) filters.tags = tags;

        const result = await makeOrderDashboardQuery(ctx.locals as Locals).list(
          filters,
          input.page ?? 1,
          Math.min(100, input.limit ?? 20),
        );
        return {
          orders: result.items.map((o) => ({
            id: o.id,
            orderNumber: o.orderNumber,
            status: o.status,
            saleRef: o.saleRef,
            total: o.capturedTotalMinor / 100,
            currency: o.currencyCode,
            customerEmail: o.customerEmail,
            customerName: o.customerName,
            trackingNumber: o.trackingNumber,
            storefrontHost: o.storefrontHost,
            tags: o.tags,
            attributes: o.attributes ?? {},
            createdAt: o.createdAt,
          })),
          pagination: {
            page: result.page,
            limit: result.limit,
            total: result.total,
            totalPages: result.totalPages,
          },
        };
      },
    },
    {
      name: "deliver_order",
      title: "Mark order delivered",
      description:
        "Mark an order DELIVERED and send the delivery email. Use this when your own logistics data is ahead of what the ecommerce platform reports.",
      requiredFeature: "ORDERS",
      writeAccess: true,
      inputSchema: z.object({ orderId: z.string().min(1) }).strict(),
      async handler(input, ctx: McpToolContext) {
        const fulfillment = makeOrderFulfillment(buildOrderFulfillmentDeps(ctx.locals as Locals));
        const out = await fulfillment.markOrderDelivered.execute(input.orderId);
        // execute() never throws for a no-op; changed:false covers NOT_FOUND (order does not
        // exist), PENDING (not yet paid, can't skip straight to delivered), DELIVERED (already
        // there), and PARTIALLY_REFUNDED/REFUNDED (a refund state blocks further fulfillment
        // transitions). All of those must surface as errors, not as a successful "delivered".
        if (out.state === "NOT_FOUND") {
          throw new McpNotFoundError(`Order not found: ${input.orderId}`);
        }
        if (!out.changed) {
          throw new McpConflictError(
            `Order ${input.orderId} was not marked delivered - its state is ${out.state}.`,
          );
        }
        return out;
      },
    },
    {
      name: "set_order_tags",
      title: "Set order tags",
      description:
        "Set an order's tags. Send either tags, which replaces the values of the default key, or attributes, which maps tag keys to their values, e.g. {\"Reason\": [\"late\"]}; only the keys sent are replaced and [] clears a key. Tags are trimmed and deduped case-insensitively; at most 20 per order, 32 characters each, no commas. A tag that matches one already used on any order, ignoring case, is stored with that existing spelling. Returns the stored tags.",
      requiredFeature: "ORDERS",
      writeAccess: true,
      inputSchema: z
        .object({ orderId: z.string().min(1), tags: z.array(z.string()).optional(), attributes: z.record(z.string(), z.array(z.string())).optional() })
        .strict(),
      async handler(input, ctx: McpToolContext) {
        const { orderTags } = makeOrderFulfillment(buildOrderFulfillmentDeps(ctx.locals as Locals));
        assertOneTagInput(input);
        const out = input.attributes ? await orderTags.setAttributes(input.orderId, input.attributes) : await orderTags.set(input.orderId, input.tags);
        if (out.state === "NOT_FOUND") throw new McpNotFoundError(`Order not found: ${input.orderId}`);
        return { orderId: input.orderId, tags: out.tags, attributes: out.attributes };
      },
      async preview(input, ctx: McpToolContext) {
        const { orderTags } = makeOrderFulfillment(buildOrderFulfillmentDeps(ctx.locals as Locals));
        assertOneTagInput(input);
        if (input.attributes) {
          const planned = await orderTags.previewAttributes(input.orderId, input.attributes);
          if (planned.state === "NOT_FOUND") throw new McpNotFoundError(`Order not found: ${input.orderId}`);
          const keys = [...new Set([...Object.keys(planned.before), ...Object.keys(planned.after)])];
          return {
            changes: keys
              .map((key) => ({ field: key, before: (planned.before[key] ?? []).join(", "), after: (planned.after[key] ?? []).join(", ") }))
              .filter((c) => c.before !== c.after),
          };
        }
        const out = await orderTags.preview(input.orderId, input.tags);
        if (out.state === "NOT_FOUND") throw new McpNotFoundError(`Order not found: ${input.orderId}`);
        return { changes: [{ field: "tags", before: out.before.join(", "), after: out.after.join(", ") }] };
      },
    },
    {
      name: "get_stats",
      title: "Get funnel stats",
      description:
        "Per-step funnel conversion counted by UNIQUE USERS, not page views - five visits by one visitor is 1. Do not compare against raw pageview counts from another system. Defaults to the last 30 days. startDate and endDate take YYYY-MM-DD (whole days in timezone, default UTC) or an exact timestamp with Z or an offset (e.g. 2026-12-31T03:00:00Z), which ignores timezone.",
      requiredFeature: "ANALYTICS",
      writeAccess: false,
      inputSchema: z
        .object({
          funnelId: z.string().optional(),
          startDate: z.string().optional(),
          endDate: z.string().optional(),
          timezone: z.string().optional(),
        })
        .strict(),
      async handler(input) {
        const now = new Date();
        const endStr = input.endDate ?? isoDate(now);
        const startStr =
          input.startDate ?? isoDate(new Date(now.getTime() - DEFAULT_LOOKBACK_DAYS * DAY_MS));

        const timezone = input.timezone ?? "UTC";
        assertValidTimezone(timezone);
        const startDate = statsBoundary(startStr, "startDate", "start", timezone);
        const endDate = statsBoundary(endStr, "endDate", "end", timezone);
        if (startDate.getTime() > endDate.getTime()) {
          throw new McpRequestError(
            `Invalid date range: endDate "${endStr}" is before startDate "${startStr}".`,
          );
        }

        const stats = await loadStatsData({
          funnelId: input.funnelId,
          fromBucketKey: startDate.toISOString(),
          toBucketKey: endDate.toISOString(),
        });
        return {
          stats,
          query: {
            funnelId: input.funnelId ?? null,
            startDate: startDate.toISOString(),
            endDate: endDate.toISOString(),
            timezone,
          },
        };
      },
    },
  ];
}
