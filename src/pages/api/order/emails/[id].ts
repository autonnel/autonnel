import { defineRoute, ApiError } from "@/lib/api/define-route";
import { makeOrderEmailMonitor } from "@/composition/order-fulfillment-deps";
import { getPrincipal, ForbiddenError } from "@/modules/identity/application/principal-resolution";
import { toFeatureKey } from "@/modules/identity/domain/feature-key";

// Readable from the order detail page (ORDERS) and the email queue (ORDERS_EMAILS).
const READ_FEATURES = [toFeatureKey("ORDERS"), toFeatureKey("ORDERS_EMAILS")];

export const GET = defineRoute(
  "GET /api/order/emails/:id",
  {},
  async ({ params, locals }) => {
    const permissions = getPrincipal()?.permissions;
    if (!permissions || !READ_FEATURES.some((f) => permissions.has(f))) {
      throw new ForbiddenError(READ_FEATURES[0]);
    }
    const email = await makeOrderEmailMonitor(locals).body(params.id!);
    if (!email) throw new ApiError(404, "Email not found");
    return email;
  },
);
