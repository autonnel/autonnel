import { z } from "zod";
import { requireFeature } from "@/modules/identity/published/principal";
import { makeAuthoring } from "@/composition/make-authoring";
import { authoringDepsFromLocals } from "@/composition/authoring-runtime";
import { getTemplateData } from "@/lib/templates/registry";
import { parseTemplateKey } from "@/modules/authoring/application/page-template-service";
import { readSellingMarkets } from "@/composition/make-commerce-gateway";
import { marketForCurrency, UnsupportedCurrencyError } from "@/composition/checkout-market";
import { containsScriptMarkup } from "@/lib/html/sanitize-rich-html";
import { McpNotFoundError, McpRequestError } from "../tool-errors";
import { PageDashboardError } from "@/modules/authoring/application/page-dashboard-service";
import { FunnelNotFoundError } from "@/modules/funnel-dashboard/application/manage-funnels.service";
import type { AnyMcpToolDefinition, McpToolContext } from "../tool-definition";

const PAGE_TYPES = ["checkout", "thankyou", "upsell", "error", "custom"] as const;
const EDITOR_TYPES = ["PUCK", "HTML", "GRAPESJS"] as const;

// Page type values are lowercase in the domain but legacy rows hold uppercase, so input
// is accepted in either casing and normalized down before it reaches the service.
// z.enum piped from a lowercasing transform keeps the input side as a plain z.string() for
// JSON Schema purposes (z.toJSONSchema drops `required` for a bare z.preprocess node here),
// so the five-value vocabulary is restored via .meta() instead.
const pageType = z
  .string()
  .transform((v) => v.toLowerCase())
  .pipe(z.enum(PAGE_TYPES))
  .meta({ enum: PAGE_TYPES });

const domainIdsSchema = z.array(z.string().min(1)).max(50);

function toDomains(domains: Array<{ id: string; host: string; isPrimary: boolean; isDefault: boolean }>) {
  return domains.map((d) => ({ id: d.id, host: d.host, isPrimary: d.isPrimary, isDefault: d.isDefault }));
}

function pages(ctx: McpToolContext) {
  return makeAuthoring(authoringDepsFromLocals(ctx.locals)).pageDashboard;
}

function toSummary(row: {
  id: string;
  name: string;
  slug: string;
  type: string;
  status: string;
  editorType: string;
  createdAt?: Date;
  updatedAt?: Date;
  lockedAt?: Date | null;
}) {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    type: row.type,
    status: row.status,
    editorType: row.editorType,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    locked: !!row.lockedAt,
    lockedAt: row.lockedAt ?? null,
  };
}

// A page's content lives in one column per editorType and the renderer reads only that column,
// so writing the other one used to return 200 at every step and still serve a blank page.
function assertContentMatchesEditor(
  page: { id: string; editorType: string },
  input: { draftData?: unknown; htmlContent?: string },
): void {
  const editorType = (page.editorType || "PUCK").toUpperCase();
  if (editorType === "PUCK") {
    if (input.htmlContent !== undefined) {
      throw new McpRequestError(
        `page ${page.id} has editorType PUCK; use draftData (Puck JSON), not htmlContent`,
      );
    }
    return;
  }
  if (input.draftData !== undefined) {
    throw new McpRequestError(
      `page ${page.id} has editorType ${editorType}; use htmlContent, not draftData`,
    );
  }
}

// Components render formatting only (scripts are stripped at render time), so a script inside
// Puck data would be stored, look fine in the API, and silently never run. Reject it up front and
// point at the page-level fields, the one place custom scripts are allowed.
function scriptPath(value: unknown, path: string): string | null {
  if (typeof value === "string") return containsScriptMarkup(value) ? path : null;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const hit = scriptPath(value[i], `${path}[${i}]`);
      if (hit) return hit;
    }
    return null;
  }
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      const hit = scriptPath(child, `${path}.${key}`);
      if (hit) return hit;
    }
  }
  return null;
}

function assertNoComponentScripts(draftData: unknown): void {
  const path = scriptPath(draftData, "draftData");
  if (path) {
    throw new McpRequestError(
      `${path} contains a script, inline event handler or javascript: link. Components render formatting only; put custom scripts in the page's headContent or bodyScripts instead.`,
    );
  }
}

const SCRIPT_FIELDS = ["headContent", "bodyScripts"] as const;

function pageScripts(settings: unknown): { headContent: string; bodyScripts: string } {
  const s = (settings ?? {}) as Record<string, unknown>;
  return {
    headContent: typeof s.headContent === "string" ? s.headContent : "",
    bodyScripts: typeof s.bodyScripts === "string" ? s.bodyScripts : "",
  };
}

function withScripts(settings: unknown, input: { headContent?: string; bodyScripts?: string }): Record<string, unknown> | null {
  if (SCRIPT_FIELDS.every((key) => input[key] === undefined)) return null;
  const next: Record<string, unknown> = { ...((settings ?? {}) as Record<string, unknown>) };
  for (const key of SCRIPT_FIELDS) if (input[key] !== undefined) next[key] = input[key];
  return next;
}

const scriptsSchema = {
  headContent: z.string().max(100_000).optional(),
  bodyScripts: z.string().max(100_000).optional(),
};

const SCRIPTS_DOC =
  " headContent (HTML injected into <head>) and bodyScripts (HTML injected before </body>) are the page's custom code, the only place scripts are allowed; they take effect immediately, not on publish. draftData must not contain <script>, on* attributes or javascript: links: components render formatting only and such writes are rejected.";

function rootCurrency(draftData: unknown): string {
  const currency = (draftData as { root?: { props?: { currency?: unknown } } } | null)?.root?.props?.currency;
  return typeof currency === "string" ? currency.trim().toUpperCase() : "";
}

// The editor only offers currencies the commerce backend sells in; API writes get the same rule,
// otherwise the page saves fine and then fails every product lookup and checkout. Only a newly
// set currency is checked, so a backend outage or a later-disabled currency never blocks other edits.
async function assertSellableCurrency(draftData: unknown, previous: unknown = null): Promise<void> {
  const currency = rootCurrency(draftData);
  if (!currency || currency === rootCurrency(previous)) return;
  try {
    await marketForCurrency(currency, readSellingMarkets);
  } catch (err) {
    if (err instanceof UnsupportedCurrencyError) {
      throw new McpRequestError(`root.props.currency: ${err.message} Sellable currencies are listed by GET /api/shop/regions.`);
    }
  }
}

export function pageTools(): AnyMcpToolDefinition[] {
  return [
    {
      name: "list_pages",
      title: "List pages",
      description:
        "List the tenant's pages with pagination. Filter by search term, page type, status, or domainId (a domain id from list_domains, or \"none\" for pages attached to no domain). Returns each page's domains and funnel bindings but not its content. locked: true means a person locked the page and every write to it fails with PAGE_LOCKED.",
      requiredFeature: "PAGES",
      writeAccess: false,
      inputSchema: z.object({
        search: z.string().optional(),
        type: z.string().optional(),
        status: z.enum(["DRAFT", "PUBLISHED"]).optional(),
        domainId: z.string().min(1).optional(),
        page: z.number().int().min(1).optional(),
        limit: z.number().int().min(1).optional(),
      }),
      async handler(input, ctx) {
        const result = await pages(ctx).list({
          search: input.search,
          type: input.type ? input.type.toLowerCase() : undefined,
          status: input.status,
          domainId: input.domainId,
          page: input.page ?? 1,
          perPage: Math.min(100, input.limit ?? 20),
        });
        const funnelsByPage = new Map<string, { funnelId: string; funnelName: string }[]>();
        for (const b of result.bindings) {
          const list = funnelsByPage.get(b.pageId) ?? [];
          list.push({ funnelId: b.funnelId, funnelName: b.funnelName });
          funnelsByPage.set(b.pageId, list);
        }
        return {
          pages: result.items.map((p) => ({
            ...toSummary(p),
            domains: toDomains(p.domains),
            funnels: funnelsByPage.get(p.id) ?? [],
          })),
          pagination: {
            page: result.page,
            limit: result.perPage,
            total: result.total,
            totalPages: result.totalPages,
          },
        };
      },
    },
    {
      name: "get_page",
      title: "Get page",
      description:
        "Get one page including draftData (work in progress), publishedData (live) and its custom code (headContent, bodyScripts). Includes the domains the page is attached to. Read this before editing so you preserve props you did not author.",
      requiredFeature: "PAGES",
      writeAccess: false,
      inputSchema: z.object({ pageId: z.string().min(1) }),
      async handler(input, ctx) {
        const row = await pages(ctx).get(input.pageId);
        return {
          ...toSummary(row),
          domains: toDomains(row.domains),
          templateName: row.templateName,
          draftData: row.draftData,
          publishedData: row.publishedData,
          htmlContent: row.htmlContent,
          draftHtml: row.draftHtml,
          meta: row.meta,
          ...pageScripts(row.settings),
          publishedAt: row.publishedAt,
        };
      },
    },
    {
      name: "create_page",
      title: "Create page",
      description:
        "Create a page. editorType defaults to PUCK, whose content is draftData (Puck JSON); pass editorType: \"HTML\" for a raw-HTML page. Pass templateKey to seed it from a page template (see list_templates; a saved custom:<id> template also seeds its settings and meta), or draftData for explicit Puck JSON; its root.props.currency (empty = store default) must be a currency the commerce backend sells in. The page starts as a draft; publish it with update_page. HTML content is not accepted here - create the page, then set it with a follow-up update_page call. A page is only served on the domains it is attached to (see list_domains). Pass domainIds (max 50) to choose them; Fails while the tenant has no domain at all (add one first). Omitted domainIds attaches the fallback default domain (isPrimary), or the earliest domain if there is none. [] attaches none. Pass defaultDomainId (one of the page's domains) to choose its default domain; omitted picks the fallback default domain, else the earliest attached. Uploads for a page go to its default domain's storage. The slug is unique per domain, so a clash on any chosen domain is rejected. Upsell, thank-you and error pages must be on every domain of the funnel's checkout pages. Pass funnelId and stepSlug to add the page to a funnel in the same call (needs funnel access); without funnelId and domainIds the page goes on the funnel's checkout domains. A page that no funnel references is not counted in funnel analytics." + SCRIPTS_DOC,
      requiredFeature: "PAGES_CREATE",
      writeAccess: true,
      // Strict: pageDashboard.create has no htmlContent field, so a caller passing it must be
      // rejected instead of having it silently dropped (see update_page for setting HTML content).
      inputSchema: z
        .object({
          name: z.string().min(1),
          slug: z.string().min(1),
          type: pageType,
          editorType: z.enum(EDITOR_TYPES).optional(),
          templateKey: z.string().optional(),
          draftData: z.unknown().optional(),
          meta: z.unknown().optional(),
          domainIds: domainIdsSchema.optional(),
          defaultDomainId: z.string().min(1).max(255).optional(),
          funnelId: z.string().min(1).optional(),
          stepSlug: z.string().min(1).optional(),
          ...scriptsSchema,
        })
        .strict(),
      async handler(input, ctx) {
        requireFeature("PAGES");
        if (input.funnelId) {
          requireFeature("FUNNELS");
          if (!input.stepSlug) throw new McpRequestError("stepSlug is required when funnelId is given");
        }
        if (input.draftData !== undefined) assertNoComponentScripts(input.draftData);
        const savedId = input.templateKey ? parseTemplateKey(input.templateKey) : null;
        if (savedId && input.editorType === "HTML") {
          throw new McpRequestError("Saved templates can only create component (Puck) pages");
        }
        const saved = savedId
          ? (await makeAuthoring(authoringDepsFromLocals(ctx.locals)).pageTemplates.get(savedId)).body
          : null;
        const draftData =
          input.draftData ??
          (saved ? saved.draftData : input.templateKey ? getTemplateData(input.templateKey) : undefined);
        await assertSellableCurrency(draftData);
        const dashboard = pages(ctx);
        const target = input.funnelId ? { funnelId: input.funnelId, stepSlug: input.stepSlug! } : null;
        let domainIds: string[] | undefined = input.domainIds;
        if (target) {
          try {
            const composing = makeAuthoring(authoringDepsFromLocals(ctx.locals)).funnelComposing;
            if (domainIds === undefined) {
              const checkoutIds = await composing.checkoutDomainIds(target.funnelId);
              if (checkoutIds.length > 0) domainIds = checkoutIds;
            }
            const hosts = new Map((await dashboard.listDomains()).map((d) => [d.id, d.host]));
            await composing.assertCanAddNewPage({
              ...target,
              page: {
                name: input.name,
                type: input.type,
                domains: (domainIds ?? []).map((id: string) => ({
                  id,
                  host: hosts.get(id) ?? id,
                  isPrimary: false,
                  isDefault: false,
                  attachedAt: new Date(0),
                })),
              },
            });
          } catch (err) {
            // The authoring service reports a missing funnel with a plain Error; the REST bridge
            // and MCP error mapping only recognise FunnelNotFoundError (404 / InvalidRequest).
            if (err instanceof Error && err.message === `Funnel not found: ${target.funnelId}`) {
              throw new FunnelNotFoundError(target.funnelId);
            }
            throw err;
          }
        }
        let row = await dashboard.create({
          name: input.name,
          slug: input.slug,
          type: input.type.toLowerCase(),
          editorType: input.editorType ?? "PUCK",
          templateName: saved ? undefined : input.templateKey,
          draftData,
          meta: input.meta ?? saved?.meta,
          settings: saved?.settings ?? undefined,
          planContent: saved?.planContent ?? undefined,
          domainIds,
          defaultDomainId: input.defaultDomainId,
        });
        const settings = withScripts(row.settings, input);
        if (settings) row = await dashboard.update(row.id, { settings });
        const result = { ...toSummary(row), domains: toDomains(row.domains) };
        if (!target) return result;
        try {
          await makeAuthoring(authoringDepsFromLocals(ctx.locals)).funnelComposing.addStep({ ...target, pageId: row.id });
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          throw new McpRequestError(
            `Page ${row.id} was created but could not be added to funnel ${target.funnelId}: ${reason}. Fix the cause and call add_funnel_page with pageId ${row.id} instead of creating the page again.`,
          );
        }
        return { ...result, funnelStep: target };
      },
    },
    {
      name: "update_page",
      title: "Update page",
      description:
        "Update a page's content or metadata. Locked pages (locked: true in get_page) reject every write with PAGE_LOCKED; only a person can unlock them in the admin. Do not retry or work around it; tell the user. A Puck page's root.props.currency (empty = store default) must be a currency the commerce backend sells in, otherwise the write is rejected. Content must match the page's editorType: draftData for PUCK pages, htmlContent for HTML pages - passing the wrong one is rejected, not silently stored. Pass publish: true to promote the draft to live and invalidate the render cache. Prefer two calls: edit, verify with get_page, then publish. Pass domainIds (max 50) to replace the domains the page is attached to; [] detaches it from all, and a page is only served on its domains. Pass defaultDomainId (one of the page's resulting domains) to change its default domain; uploads for a page go to its default domain's storage. The slug is unique per domain, so a rename or attach that clashes on any domain is rejected whole. Upsell, thank-you and error pages must stay on every domain of the funnel's checkout pages, otherwise the change is rejected." + SCRIPTS_DOC,
      requiredFeature: "PAGES",
      writeAccess: true,
      inputSchema: z
        .object({
          pageId: z.string().min(1),
          name: z.string().min(1).optional(),
          slug: z.string().min(1).optional(),
          draftData: z.unknown().optional(),
          htmlContent: z.string().optional(),
          meta: z.unknown().optional(),
          publish: z.boolean().optional(),
          domainIds: domainIdsSchema.optional(),
          defaultDomainId: z.string().min(1).max(255).optional(),
          ...scriptsSchema,
        })
        .strict(),
      async handler(input, ctx) {
        const dashboard = pages(ctx);
        const current = await dashboard.get(input.pageId);
        assertContentMatchesEditor(current, input);
        if (input.draftData !== undefined) assertNoComponentScripts(input.draftData);
        if (input.draftData !== undefined) await assertSellableCurrency(input.draftData, current.draftData);
        const patch: Record<string, unknown> = {};
        if (input.name !== undefined) patch.name = input.name;
        if (input.slug !== undefined) patch.slug = input.slug;
        if (input.draftData !== undefined) patch.draftData = input.draftData;
        if (input.htmlContent !== undefined) patch.htmlContent = input.htmlContent;
        if (input.meta !== undefined) patch.meta = input.meta;
        if (input.domainIds !== undefined) patch.domainIds = input.domainIds;
        if (input.defaultDomainId !== undefined) patch.defaultDomainId = input.defaultDomainId;
        const settings = withScripts(current.settings, input);
        if (settings) patch.settings = settings;
        if (input.publish) patch.status = "PUBLISHED";
        const row = await dashboard.update(input.pageId, patch);
        return { ...toSummary(row), domains: toDomains(row.domains) };
      },
      async preview(input, ctx) {
        const dashboard = pages(ctx);
        const current = await dashboard.get(input.pageId).catch((err) => {
          if (err instanceof PageDashboardError && err.status === 404) throw new McpNotFoundError(err.message);
          throw err;
        });
        assertContentMatchesEditor(current, input);
        const changes: Array<{ field: string; before: string | null; after: string | null }> = [];
        const add = (field: string, before: string | null, after: string | null) => {
          if (before !== after) changes.push({ field, before, after });
        };
        const hostOf = new Map<string, string>(current.domains.map((d) => [d.id, d.host]));
        const domainIds = input.domainIds as string[] | undefined;
        const defaultDomainId = input.defaultDomainId as string | undefined;
        const needHosts = domainIds?.some((id) => !hostOf.has(id)) || (defaultDomainId && !hostOf.has(defaultDomainId));
        if (needHosts) for (const d of await dashboard.listDomains()) if (!hostOf.has(d.id)) hostOf.set(d.id, d.host);
        const hostFor = (id: string, message: string) => {
          const host = hostOf.get(id);
          if (!host) throw new McpRequestError(message);
          return host;
        };
        if (input.name !== undefined) add("name", current.name, input.name);
        if (input.slug !== undefined) add("slug", current.slug, input.slug);
        if (input.publish) add("publish", current.status, "PUBLISHED");
        if (domainIds !== undefined) {
          const after = [...new Set(domainIds)].map((id) => hostFor(id, `Unknown domain "${id}"`));
          add("domainIds", current.domains.map((d) => d.host).join(", "), after.join(", "));
        }
        if (defaultDomainId !== undefined) {
          add(
            "defaultDomainId",
            current.domains.find((d) => d.isDefault)?.host ?? null,
            hostFor(defaultDomainId, "Domain not found"),
          );
        }
        if (input.draftData !== undefined || input.htmlContent !== undefined) add("content", null, "changed");
        return { changes };
      },
    },
  ];
}
