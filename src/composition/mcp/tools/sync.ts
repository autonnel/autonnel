import { z } from "zod";
import { readSyncOrders } from "@/composition/sync/orders";
import { readSyncAdSpend } from "@/composition/sync/ad-spend";
import { readSyncAdObjects } from "@/composition/sync/ad-objects";
import { InvalidSyncCursorError } from "@/composition/sync/cursor";
import { SYNC_DEFAULT_LIMIT, SYNC_MAX_LIMIT, type SyncPage, type SyncPageArgs } from "@/composition/sync/common";
import { McpRequestError } from "../tool-errors";
import type { AnyMcpToolDefinition } from "../tool-definition";

const pageInput = z
  .object({
    cursor: z.string().min(1).optional(),
    limit: z.number().int().min(1).max(SYNC_MAX_LIMIT).optional(),
  })
  .strict();

const PAGING =
  ` Cursor-paged: pass the previous nextCursor as cursor; nextCursor is null only on an empty page, so keep the last non-null one to resume later. limit 1..${SYNC_MAX_LIMIT} (default ${SYNC_DEFAULT_LIMIT}). Rows changed in the last 60 seconds are held back until they settle. Amounts are integer ISO 4217 minor units of the row's currency (1000 JPY = 1000 yen, 1000 KWD = 1.000 dinar); times are UTC ISO 8601.`;

function pageHandler<T>(read: (args: SyncPageArgs) => Promise<SyncPage<T>>) {
  return async (input: z.infer<typeof pageInput>) => {
    try {
      return await read({ cursor: input.cursor, limit: input.limit ?? SYNC_DEFAULT_LIMIT });
    } catch (err) {
      if (err instanceof InvalidSyncCursorError) throw new McpRequestError("Invalid or unknown cursor");
      throw err;
    }
  };
}

export function syncTools(): AnyMcpToolDefinition[] {
  return [
    {
      name: "sync_orders",
      title: "Sync orders",
      description:
        "Incremental export of every order, ordered by (updatedAt, id); a status change or refund re-sends the order. status is PENDING | PAID | PARTIALLY_REFUNDED | REFUNDED | CANCELLED (shipped and delivered orders are PAID). paidAt is the capture time for paid prepaid orders, null when unpaid or cash on delivery (paymentProvider 'COD'). refunds is the cumulative list. backendOrderRef is the commerce backend's order number (null until the fulfillment sync has learned it). attribution holds the campaign_id/adset_id/ad_id from the landing URL, or null. country is the shipping country (ISO alpha-2) or null." +
        PAGING,
      requiredFeature: "ORDERS",
      writeAccess: false,
      inputSchema: pageInput,
      handler: pageHandler(readSyncOrders),
    },
    {
      name: "sync_ad_spend",
      title: "Sync ad spend",
      description:
        "Incremental export of daily ad metrics from OAuth-connected ad accounts, ordered by (syncedAt, platform, accountId, adId, date). One row per ad per day; date is the account's own reporting day in accountTimezone, and a later row with the same (platform, accountId, adId, date) replaces the earlier one." +
        PAGING,
      requiredFeature: "ANALYTICS",
      writeAccess: false,
      inputSchema: pageInput,
      handler: pageHandler(readSyncAdSpend),
    },
    {
      name: "sync_ad_objects",
      title: "Sync ad objects",
      description:
        "Incremental export of campaigns, adsets and ads seen in OAuth-connected ad accounts, ordered by (updatedAt, id). Identity is (platform, level, id); objects are never deleted, and a renamed or re-parented object re-appears with a newer updatedAt." +
        PAGING,
      requiredFeature: "ANALYTICS",
      writeAccess: false,
      inputSchema: pageInput,
      handler: pageHandler(readSyncAdObjects),
    },
  ];
}
