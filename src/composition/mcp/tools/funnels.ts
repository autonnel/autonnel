import { z } from "zod";
import { makeFunnelDashboard } from "@/composition/make-funnel-dashboard";
import { createFunnelWithDefaults } from "@/composition/create-funnel-with-defaults";
import { authoringDepsFromLocals } from "@/composition/authoring-runtime";
import { FunnelNotFoundError } from "@/modules/funnel-dashboard/application/manage-funnels.service";
import { MAX_TAG_LENGTH, MAX_TAGS_PER_FUNNEL, normalizeTags } from "@/lib/funnels/tags";
import { McpNotFoundError } from "../tool-errors";
import type { AnyMcpToolDefinition, McpToolContext } from "../tool-definition";

// A step is exactly { stepSlug, pageId } (src/modules/authoring/domain/funnel.ts). Order is
// array position and a step's funnel role is the referenced page's own `type`; there is no
// stored pageType, order, subOrder, or step id.
interface RawStep {
  stepSlug?: string;
  pageId?: string;
}

function db(ctx: McpToolContext) {
  return authoringDepsFromLocals(ctx.locals).db;
}

async function readSteps(ctx: McpToolContext, funnelId: string): Promise<RawStep[]> {
  const row = await db(ctx).funnel.findUnique({ where: { id: funnelId }, select: { id: true, steps: true } });
  if (!row) throw new FunnelNotFoundError(funnelId);
  return Array.isArray(row.steps) ? (row.steps as RawStep[]) : [];
}

function toSummary(f: {
  id: string; name: string; description: string | null; tags: string[]; createdAt: Date; updatedAt: Date;
}) {
  return {
    id: f.id,
    name: f.name,
    description: f.description,
    tags: f.tags,
    createdAt: f.createdAt,
    updatedAt: f.updatedAt,
  };
}

async function previewTarget(ctx: McpToolContext, funnelId: string) {
  try {
    const funnel = await makeFunnelDashboard().funnels.get(funnelId);
    return { funnel, steps: await readSteps(ctx, funnelId) };
  } catch (err) {
    if (err instanceof FunnelNotFoundError) throw new McpNotFoundError(err.message);
    throw err;
  }
}

const TAGS_RULE = `Tags are trimmed and deduped case-insensitively; each is at most ${MAX_TAG_LENGTH} characters, at most ${MAX_TAGS_PER_FUNNEL} per funnel.`;

export function funnelTools(): AnyMcpToolDefinition[] {
  return [
    {
      name: "list_funnels",
      title: "List funnels",
      description:
        "List the tenant's funnels with a step count each. Use get_funnel for the step list and the entry step slug.",
      requiredFeature: "FUNNELS",
      writeAccess: false,
      inputSchema: z.object({
        page: z.number().int().min(1).optional(),
        limit: z.number().int().min(1).optional(),
      }),
      async handler(input, ctx) {
        const all = await makeFunnelDashboard().funnels.list();
        const page = input.page ?? 1;
        const limit = Math.min(100, input.limit ?? 50);
        const slice = all.slice((page - 1) * limit, page * limit);
        // One batched query for the whole page's steps instead of one findUnique per funnel.
        const rows = slice.length
          ? await db(ctx).funnel.findMany({
              where: { id: { in: slice.map((f) => f.id) } },
              select: { id: true, steps: true },
            })
          : [];
        const stepCountById = new Map(
          rows.map((r) => [r.id, Array.isArray(r.steps) ? (r.steps as RawStep[]).length : 0]),
        );
        const funnels = slice.map((f) => ({
          ...toSummary(f),
          stepCount: stepCountById.get(f.id) ?? 0,
        }));
        return {
          funnels,
          pagination: {
            page,
            limit,
            total: all.length,
            totalPages: Math.max(1, Math.ceil(all.length / limit)),
          },
        };
      },
    },
    {
      name: "get_funnel",
      title: "Get funnel",
      description:
        "Get one funnel with its ordered steps. Each step is { stepSlug, pageId, page }; the step's role in the flow is page.type. entryStepSlug is the first step - its URL is /n/{funnelId}/{stepSlug}.",
      requiredFeature: "FUNNELS",
      writeAccess: false,
      inputSchema: z.object({ funnelId: z.string().min(1) }),
      async handler(input, ctx) {
        const summary = await makeFunnelDashboard().funnels.get(input.funnelId);
        const rawSteps = await readSteps(ctx, input.funnelId);
        const pageIds = rawSteps.map((s) => s.pageId).filter((id): id is string => Boolean(id));
        const pages = pageIds.length
          ? await db(ctx).page.findMany({
              where: { id: { in: pageIds } },
              select: { id: true, slug: true, name: true, type: true, status: true },
            })
          : [];
        const byId = new Map(pages.map((p) => [p.id, p]));
        // Step order is the array order; an orphaned step (page deleted) is preserved with
        // page: null so callers can see and repair it.
        const steps = rawSteps.map((s) => ({
          stepSlug: s.stepSlug ?? null,
          pageId: s.pageId ?? null,
          page: s.pageId ? byId.get(s.pageId) ?? null : null,
        }));
        return { ...toSummary(summary), entryStepSlug: steps[0]?.stepSlug ?? null, steps };
      },
    },
    {
      name: "create_funnel",
      title: "Create funnel",
      description:
        `Create a funnel. Steps for the tenant's thank-you and error pages are added automatically, creating those pages from templates if none exist. Attach landing, checkout and upsell pages with add_funnel_page. Fails while the tenant has no domain. ${TAGS_RULE}`,
      requiredFeature: "FUNNELS",
      writeAccess: true,
      inputSchema: z
        .object({
          name: z.string().min(1),
          description: z.string().optional(),
          tags: z.array(z.string()).optional(),
        })
        .strict(),
      async handler(input, ctx) {
        const funnel = await createFunnelWithDefaults({
          name: input.name,
          description: input.description,
          tags: input.tags,
          locals: ctx.locals,
        });
        return toSummary(funnel);
      },
    },
    {
      name: "update_funnel",
      title: "Update funnel",
      description: `Rename a funnel, change its description or replace its tags (tags replaces the whole list). ${TAGS_RULE}`,
      requiredFeature: "FUNNELS",
      writeAccess: true,
      inputSchema: z
        .object({
          funnelId: z.string().min(1),
          name: z.string().min(1).optional(),
          description: z.string().nullable().optional(),
          tags: z.array(z.string()).optional(),
        })
        .strict(),
      async handler(input) {
        const patch: { name?: string; description?: string | null; tags?: string[] } = {};
        if (input.name !== undefined) patch.name = input.name;
        if (input.description !== undefined) patch.description = input.description;
        if (input.tags !== undefined) patch.tags = input.tags;
        return toSummary(await makeFunnelDashboard().funnels.update(input.funnelId, patch));
      },
      async preview(input, ctx) {
        const { funnel } = await previewTarget(ctx, input.funnelId);
        const changes: Array<{ field: string; before: string | null; after: string | null }> = [];
        const add = (field: string, before: string | null, after: string | null) => {
          if (before !== after) changes.push({ field, before, after });
        };
        if (input.name !== undefined) add("name", funnel.name, input.name.trim());
        if (input.description !== undefined) add("description", funnel.description, input.description?.trim() || null);
        if (input.tags !== undefined) add("tags", funnel.tags.join(", "), normalizeTags(input.tags).join(", "));
        return { changes };
      },
    },
    {
      name: "delete_funnel",
      title: "Delete funnel",
      description:
        "Delete a funnel. The pages it referenced are not deleted - they stay available to other funnels.",
      requiredFeature: "FUNNELS",
      writeAccess: true,
      inputSchema: z.object({ funnelId: z.string().min(1) }).strict(),
      async handler(input) {
        await makeFunnelDashboard().funnels.remove(input.funnelId);
        return { deleted: true, funnelId: input.funnelId };
      },
      async preview(input, ctx) {
        const { funnel, steps } = await previewTarget(ctx, input.funnelId);
        return { changes: [], note: `Deletes funnel "${funnel.name}" with ${steps.length} steps. Pages are kept.` };
      },
    },
  ];
}
