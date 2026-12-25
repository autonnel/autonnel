import { PageDashboardError } from "@/modules/authoring/application/page-dashboard-service";
import { FunnelStepError } from "@/modules/authoring/domain/funnel";
import { FunnelNotFoundError } from "@/modules/funnel-dashboard/application/manage-funnels.service";
import { DomainConflictError, DomainNotFoundError } from "@/modules/site-config/application/manage-domains.service";
import { CommerceNotConfiguredError } from "@/composition/make-commerce-gateway";
import { UnsafeUrlError, ResponseTooLargeError } from "@/lib/utils/safe-url";
import { StorageNotConfiguredError } from "@/lib/s3";
import { FunnelUrlError } from "@/lib/funnels/funnel-url-path";
import { TagValidationError } from "@/lib/funnels/tags";
import { PageLockedError } from "@/lib/pages/page-lock";
import { McpRequestError } from "./tool-errors";

export const COMMERCE_NOT_CONFIGURED_MESSAGE =
  "No ecommerce backend is connected. Configure one in Settings -> Ecommerce before reading the catalog.";

// Tool failures the caller can act on, worded for them. Anything else returns null: it may carry
// connection strings or provider payloads, so it must stay in the server log.
export function userFacingToolMessage(err: unknown): string | null {
  if (err instanceof McpRequestError) return err.message;
  // A plugin bundles its own code, so its refusals are recognised by name, not by class.
  if (err instanceof Error && err.name === "PluginToolError") return err.message;
  if (err instanceof PageLockedError) return `${err.code}: ${err.message}`;
  if (err instanceof CommerceNotConfiguredError) return COMMERCE_NOT_CONFIGURED_MESSAGE;
  if (
    err instanceof PageDashboardError ||
    err instanceof FunnelNotFoundError ||
    err instanceof TagValidationError ||
    err instanceof FunnelUrlError ||
    err instanceof DomainNotFoundError ||
    err instanceof DomainConflictError ||
    err instanceof FunnelStepError ||
    err instanceof StorageNotConfiguredError ||
    err instanceof UnsafeUrlError ||
    err instanceof ResponseTooLargeError
  ) {
    return err.message;
  }
  return null;
}
