import { z } from "zod";
import { AuditQueryError, auditQueryShape } from "@/lib/audit/query";
import { listAuditLog } from "@/lib/audit/read";
import { AUDIT_PAGE_MAX } from "@/lib/audit/repository";
import { getPrincipal } from "@/modules/identity/published/principal";
import { McpRequestError } from "../tool-errors";
import type { AnyMcpToolDefinition } from "../tool-definition";

export function auditTools(): AnyMcpToolDefinition[] {
  return [
    {
      name: "list_audit_log",
      title: "List audit log",
      description:
        "Who changed what in the admin, newest first: time, channel (actorKind: session = signed-in person, rest/mcp = API key, agent = assistant action, watch, cron, cli, system), actor, action (e.g. page.published, page.deleted, funnel.step_replaced, domain.settings_changed, config.changed, role.grants_changed, request for unclassified writes), entity, summary, field changes (secrets show [redacted]) and, for page, funnel and domain changes, the affected pages as they were before the change with their sessions in the 3 days before (sessions3d, adSessions3d from ad clicks). Filters: range 24h/7d/30d/365d (default 7d) or from/to (YYYY-MM-DD as UTC days, or ISO times), actorKind, actorUserId, apiKeyId, action (prefix: \"page.\" for every page action), entityType (page, funnel, experiment, domain, config, user, role, api_key, payment_account, watch, goal, request, ...), entityId, q (text in summary or entity label). At most 200 entries per call (limit, default 50); pass nextCursor back as cursor for older entries. Entries about funnels you cannot see are left out.",
      requiredFeature: "SETTINGS_AUDIT",
      writeAccess: false,
      respectsFunnelVisibility: true,
      inputSchema: z.object(auditQueryShape).strict(),
      async handler(input) {
        const principal = getPrincipal();
        if (!principal) throw new McpRequestError("No authenticated caller.");
        let page;
        try {
          page = await listAuditLog({ ...input, limit: Math.min(AUDIT_PAGE_MAX, input.limit ?? 50) }, principal.userId);
        } catch (err) {
          if (err instanceof AuditQueryError) throw new McpRequestError(err.message);
          throw err;
        }
        return {
          range: page.range,
          entries: page.rows.map((r) => ({
            id: r.id,
            occurredAt: r.occurredAt,
            actorKind: r.actorKind,
            actor: r.actorLabel,
            actorUserId: r.actorUserId,
            apiKeyId: r.apiKeyId,
            agentActionId: r.agentActionId,
            action: r.action,
            entityType: r.entityType,
            entityId: r.entityId,
            entityLabel: r.entityLabel,
            summary: r.summary,
            changes: r.changes,
            pages: r.context?.pages.length
              ? r.context.pages.map((p) => ({
                  pageId: p.pageId,
                  url: p.url,
                  funnelId: p.funnelId,
                  sessions3d: p.visits3d,
                  adSessions3d: p.adVisits3d,
                }))
              : null,
            ip: r.ip,
            requestPath: r.requestPath,
          })),
          nextCursor: page.nextCursor,
        };
      },
    },
  ];
}
