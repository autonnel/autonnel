import { z } from "zod";
import { makeFunnelDashboard } from "@/composition/make-funnel-dashboard";
import { createFunnelWithDefaults } from "@/composition/create-funnel-with-defaults";
import { authoringDepsFromLocals } from "@/composition/authoring-runtime";
import { FunnelNotFoundError } from "@/modules/funnel-dashboard/application/manage-funnels.service";
import { loadFunnelViewUrl } from "@/lib/dashboard/funnels-data";
import { funnelUrlHref, type FunnelUrl, type FunnelUrlInput } from "@/lib/funnels/funnel-url";
import { normalizeFunnelUrlPath } from "@/lib/funnels/funnel-url-path";
import { MAX_TAG_LENGTH, MAX_TAGS_PER_FUNNEL } from "@/lib/funnels/tags";
import { makeTags } from "@/composition/make-tags";
import type { Attributes } from "@/lib/tags/filter";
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
  id: string; name: string; description: string | null; tags: string[]; attributes: Attributes; url: FunnelUrl | null; createdAt: Date; updatedAt: Date;
}) {
  return {
    id: f.id,
    name: f.name,
    description: f.description,
    tags: f.tags,
    attributes: f.attributes,
    url: f.url ? { domain: f.url.domain, path: f.url.path, followsPage: f.url.domainId === null } : null,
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

const TAGS_RULE = `Tags are trimmed and deduped case-insensitively; each is at most ${MAX_TAG_LENGTH} characters, at most ${MAX_TAGS_PER_FUNNEL} per funnel over all keys. attributes maps a tag key to its list of values, e.g. {"Project": ["Alpha"]}; only the keys sent are replaced and [] clears a key. Keys must exist (list_tag_keys shows them, with which are required and which take one value); new values are created as needed, except under a key with restricted true, which only takes the values list_tag_keys lists for it (anything else is refused). tags is shorthand for the default key.`;

const attributesSchema = z.record(z.string(), z.array(z.string()));

const URL_RULE =
  "url { domain?, path } gives the funnel its own address, which opens its first page (landing, or checkout when there is no landing page) instead of that page's own address. Leave domain out to follow the first page's domains: the address then moves with the page. A domain, when given, must be one of your domains, and a checkout page that opens the funnel must be attached to it. path has no file extension and must not be the address of a page or another funnel (on that domain, or on any domain when domain is left out).";

const urlSchema = z.object({ domain: z.string().min(1).optional(), path: z.string().min(1) }).strict();

export function funnelTools(): AnyMcpToolDefinition[] {
  return [
    {
      name: "list_funnels",
      title: "List funnels",
      description:
        "List the tenant's funnels with a step count each. url is the funnel's own address { domain, path, followsPage }, null when its first page's address is used. Use get_funnel for the step list and the entry step slug.",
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
        "Get one funnel with its ordered steps. Each step is { stepSlug, pageId, page }; the step's role in the flow is page.type. entryStepSlug is the first step - its URL is /n/{funnelId}/{stepSlug}. url is the funnel's own address { domain, path, followsPage } or null; entryUrl is the address visitors should be sent to (the funnel's own, else its first page's with ?funnelId=, keep that parameter; null when neither exists).",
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
        const entryUrl = await loadFunnelViewUrl(input.funnelId);
        return { ...toSummary(summary), entryUrl, entryStepSlug: steps[0]?.stepSlug ?? null, steps };
      },
    },
    {
      name: "create_funnel",
      title: "Create funnel",
      description:
        `Create a funnel. Steps for the tenant's thank-you and error pages are added automatically, creating those pages from templates if none exist. Attach landing, checkout and upsell pages with add_funnel_page. Fails while the tenant has no domain. Without url, the funnel gets its own address automatically when its first landing or checkout page is added. ${URL_RULE} ${TAGS_RULE}`,
      requiredFeature: "FUNNELS",
      writeAccess: true,
      inputSchema: z
        .object({
          name: z.string().min(1),
          description: z.string().optional(),
          tags: z.array(z.string()).optional(),
          attributes: attributesSchema.optional(),
          url: urlSchema.optional(),
        })
        .strict(),
      async handler(input, ctx) {
        const funnel = await createFunnelWithDefaults({
          name: input.name,
          description: input.description,
          tags: input.tags,
          ...(input.attributes !== undefined ? { attributes: input.attributes } : {}),
          url: input.url,
          locals: ctx.locals,
        });
        return toSummary(funnel);
      },
    },
    {
      name: "update_funnel",
      title: "Update funnel",
      description: `Rename a funnel, change its description, replace its tags or set its url (null goes back to the first page's address). Changing or clearing a url makes the old address stop working, so ads that use it break. ${URL_RULE} ${TAGS_RULE}`,
      requiredFeature: "FUNNELS",
      writeAccess: true,
      inputSchema: z
        .object({
          funnelId: z.string().min(1),
          name: z.string().min(1).optional(),
          description: z.string().nullable().optional(),
          tags: z.array(z.string()).optional(),
          attributes: attributesSchema.optional(),
          url: urlSchema.nullable().optional(),
        })
        .strict(),
      async handler(input) {
        const patch: { name?: string; description?: string | null; tags?: string[]; attributes?: Attributes; url?: FunnelUrlInput | null } = {};
        if (input.name !== undefined) patch.name = input.name;
        if (input.description !== undefined) patch.description = input.description;
        if (input.tags !== undefined) patch.tags = input.tags;
        if (input.attributes !== undefined) patch.attributes = input.attributes;
        if (input.url !== undefined) patch.url = input.url;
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
        changes.push(...(await makeFunnelDashboard().funnels.previewTags(input.funnelId, { tags: input.tags, attributes: input.attributes })));
        if (input.url !== undefined) {
          const path = input.url && normalizeFunnelUrlPath(input.url.path);
          const domain = input.url?.domain?.trim().toLowerCase();
          add("url", funnel.url ? funnelUrlHref(funnel.url) : null, path && (domain ? funnelUrlHref({ domain, path }) : `/${path} on the first page's domain`));
        }
        return { changes };
      },
    },
    {
      name: "list_tag_keys",
      title: "List tag keys",
      description:
        "List the tag keys an admin defined, in display order. Each: key (its name, used in attributes and in tag filters as key:value), multi (false: one value per object), requiredOn (the types that must have it: a new or edited object of that type is refused without it; only types people create by hand, now funnel), required (same as requiredOn containing funnel), restricted (true: only the listed values can be assigned, new ones are refused), appliesTo (funnel, order, ad_account, or plugin:<name> for objects of an installed plugin) and its values (for a restricted key: every listed value, used or not). Keys and listed values are managed in Settings > Tags only.",
      requiredFeature: "FUNNELS",
      writeAccess: false,
      inputSchema: z.object({}).strict(),
      async handler() {
        const keys = await makeTags().overview();
        return {
          keys: keys.map((k) => ({ key: k.name, multi: k.multi, requiredOn: k.requiredOn, required: k.requiredOn.includes('funnel'), restricted: !!k.restricted, appliesTo: k.appliesTo, values: k.values.map((v) => v.value) })),
        };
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
