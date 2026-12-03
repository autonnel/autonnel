import { z } from "zod";
import { TEMPLATE_REGISTRY, getTemplateByValue, getTemplateData } from "@/lib/templates/registry";
import { makeAuthoring } from "@/composition/make-authoring";
import { authoringDepsFromLocals } from "@/composition/authoring-runtime";
import {
  parseTemplateKey,
  toTemplateKey,
  type PageTemplateSummary,
} from "@/modules/authoring/application/page-template-service";
import { getPrincipal, requireFeature } from "@/modules/identity/published/principal";
import { McpRequestError } from "../tool-errors";
import type { AnyMcpToolDefinition, McpToolContext } from "../tool-definition";
import type { TemplateDescriptor } from "@/lib/templates/types";

// The registry names fields for the builder UI; the API surface uses key/name/description
// so callers are not exposed to internal naming.
function toMeta(t: TemplateDescriptor) {
  return {
    key: t.value,
    name: t.label,
    description: t.subtitle,
    pageType: t.defaultPageType,
    section: t.section,
    defaultSlug: t.defaultSlug,
    source: "builtin" as const,
  };
}

function toSavedMeta(t: PageTemplateSummary) {
  return {
    key: toTemplateKey(t.id),
    name: t.name,
    pageType: t.pageType,
    defaultSlug: t.defaultSlug,
    source: "saved" as const,
    createdBy: t.createdBy,
    createdAt: t.createdAt.toISOString(),
  };
}

function templates(ctx: McpToolContext) {
  return makeAuthoring(authoringDepsFromLocals(ctx.locals)).pageTemplates;
}

export function pageTemplateTools(): AnyMcpToolDefinition[] {
  return [
    {
      name: "list_templates",
      title: "List page templates",
      description:
        "List Puck page templates: built-in ones (source \"builtin\") and templates saved from this tenant's pages (source \"saved\", key \"custom:<id>\"). Saved templates are frozen snapshots and carry the source page's product references and settings. Use a returned key as templateKey in create_page, or pass it to get_template to read the full component JSON.",
      requiredFeature: "PAGES",
      writeAccess: false,
      inputSchema: z.object({ pageType: z.string().optional() }),
      async handler(input, ctx) {
        const wanted = input.pageType?.toUpperCase();
        const matches = (type: string) => !wanted || type.toUpperCase() === wanted;
        const builtin = TEMPLATE_REGISTRY.filter((t) => matches(String(t.defaultPageType))).map(toMeta);
        const saved = (await templates(ctx).list()).filter((t) => matches(t.pageType)).map(toSavedMeta);
        const all = [...builtin, ...saved];
        return { templates: all, count: all.length };
      },
    },
    {
      name: "get_template",
      title: "Get page template",
      description:
        "Get one page template's full Puck JSON. This JSON is the authoritative reference for which components exist and what props they accept - read it instead of inventing draftData.",
      requiredFeature: "PAGES",
      writeAccess: false,
      inputSchema: z.object({ key: z.string().min(1) }),
      async handler(input, ctx) {
        const savedId = parseTemplateKey(input.key);
        if (savedId) {
          const t = await templates(ctx).get(savedId);
          return { ...toSavedMeta(t), data: t.body.draftData };
        }
        const descriptor = getTemplateByValue(input.key);
        if (!descriptor) {
          throw new McpRequestError(`Unknown template key: ${input.key}`);
        }
        return { ...toMeta(descriptor), data: getTemplateData(input.key) };
      },
    },
    {
      name: "save_page_as_template",
      title: "Save page as template",
      description:
        "Save a Puck page as a tenant template (a frozen snapshot of its current draft content, product references and settings). Name defaults to the page name. Templates cannot be edited afterwards; delete and save again to change one. Returns the template with its custom:<id> key.",
      requiredFeature: "PAGES",
      writeAccess: true,
      inputSchema: z.object({ pageId: z.string().min(1), name: z.string().optional() }),
      async handler(input, ctx) {
        return toSavedMeta(await templates(ctx).saveFromPage(input.pageId, input.name, getPrincipal()?.userId ?? null));
      },
    },
    {
      name: "delete_template",
      title: "Delete saved template",
      description:
        "Delete a saved template by its custom:<id> key. Built-in templates cannot be deleted. Pages created from the template are not affected.",
      requiredFeature: "PAGES_DELETE",
      writeAccess: true,
      inputSchema: z.object({ key: z.string().min(1) }),
      async handler(input, ctx) {
        requireFeature("PAGES");
        const id = parseTemplateKey(input.key);
        if (!id) throw new McpRequestError("Only saved templates (custom:...) can be deleted");
        await templates(ctx).delete(id);
        return { deleted: input.key };
      },
    },
  ];
}
