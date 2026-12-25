import { z } from "zod";
import { resolveVisibleFunnels } from "@/lib/policy/visible-funnels";
import { nextStepInWorkflow } from "@/lib/funnel-step-order";
import { tenantPageSessions } from "@/lib/pages/page-sessions";
import { extractPageLinks } from "@/lib/pages/page-links";
import { FUNNEL_URL_SELECT, type FunnelUrlRow } from "@/lib/funnels/funnel-url";
import { withFollowedDomains } from "@/lib/funnels/followed-url";
import { funnelUrlsByPage } from "@/lib/funnels/funnel-url-pages";
import { findFunnelEntryByUrl } from "@/lib/storefront/funnel-url-lookup";
import { findPublishedPageByHost } from "@/lib/storefront/find-page-by-host";
import { nextStepHref } from "@/lib/storefront/next-step-href";
import { loadPageEntryUrls, loadPageHosts } from "@/lib/storefront/sibling-hosts";
import { getCurrentTenantId } from "@/lib/tenant/context";
import { getPrincipal } from "@/modules/identity/published/principal";
import { getTenantPrisma } from "@/modules/platform/infra/prisma-tenant-extension";
import type { VisibleFunnels } from "@/lib/plugins/types";
import { McpNotFoundError, McpRequestError } from "../tool-errors";
import type { AnyMcpToolDefinition } from "../tool-definition";


interface FunnelRow extends FunnelUrlRow {
  id: string;
  steps: unknown;
}

interface Membership {
  funnelId: string;
  stepSlug: string | null;
}

interface StepJson {
  stepSlug?: string;
  pageId?: string;
}

const stepsOf = (f: FunnelRow): StepJson[] => (Array.isArray(f.steps) ? (f.steps as StepJson[]).filter((s) => s && typeof s === "object") : []);

async function callerVisibility(): Promise<VisibleFunnels> {
  const principal = getPrincipal();
  if (!principal) throw new McpRequestError("No authenticated caller.");
  return resolveVisibleFunnels({ id: principal.userId });
}

// Addresses of the funnels in `visible`, by the page each one opens.
const visibleFunnelUrls = (funnels: FunnelRow[], visible: VisibleFunnels) =>
  funnelUrlsByPage(funnels.filter((f) => canSee(visible, f.id)), async (ids) =>
    getTenantPrisma().page.findMany({ where: { id: { in: ids } }, select: { id: true, type: true } }),
  );

const canSee = (visible: VisibleFunnels, funnelId: string) => visible.all || (visible.funnelIds ?? []).includes(funnelId);

function membershipsByPage(funnels: FunnelRow[], visible: VisibleFunnels): Map<string, Membership[]> {
  const out = new Map<string, Membership[]>();
  for (const funnel of funnels) {
    if (!canSee(visible, funnel.id)) continue;
    for (const step of stepsOf(funnel)) {
      if (!step.pageId) continue;
      const list = out.get(step.pageId) ?? [];
      if (!list.some((m) => m.funnelId === funnel.id)) list.push({ funnelId: funnel.id, stepSlug: step.stepSlug ?? null });
      out.set(step.pageId, list);
    }
  }
  return out;
}

function absolute(href: string, host: string | null): string | null {
  if (!href) return null;
  if (!href.startsWith("/")) return href;
  return host ? `https://${host}${href}` : href;
}

// Next step of each (page, funnel) pair as the storefront CTA resolves it on the page's own host.
async function nextStepUrls(
  pairs: Array<{ pageId: string; funnelId: string; host: string | null }>,
  funnels: FunnelRow[],
): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  if (pairs.length === 0) return out;
  const byId = new Map(funnels.map((f) => [f.id, f]));
  const stepPageIds = [...new Set(pairs.flatMap((p) => stepsOf(byId.get(p.funnelId)!).map((s) => s.pageId).filter((id): id is string => !!id)))];
  const stepPages = (await getTenantPrisma().page.findMany({
    where: { id: { in: stepPageIds } },
    select: { id: true, type: true, slug: true },
  })) as Array<{ id: string; type: string | null; slug: string }>;
  const typeById = new Map(stepPages.map((p) => [p.id, p.type]));
  const slugById = new Map(stepPages.map((p) => [p.id, p.slug]));
  const nextIds = new Map<string, string>();
  for (const pair of pairs) {
    const { next } = nextStepInWorkflow(stepsOf(byId.get(pair.funnelId)!), typeById, pair.pageId);
    if (next?.pageId && slugById.has(next.pageId)) nextIds.set(`${pair.pageId}:${pair.funnelId}`, next.pageId);
  }
  const hosts = await loadPageHosts([...new Set(nextIds.values())]);
  for (const pair of pairs) {
    const key = `${pair.pageId}:${pair.funnelId}`;
    const nextId = nextIds.get(key);
    const href = nextId
      ? nextStepHref({ nextSlug: slugById.get(nextId) ?? null, nextHosts: hosts.get(nextId) ?? [], requestHost: pair.host ?? "" })
      : "";
    out.set(key, absolute(href, pair.host));
  }
  return out;
}

const hostOf = (url: string | null | undefined): string | null => {
  if (!url) return null;
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
};

const notVisible = (what: string) => new McpNotFoundError(`${what} not found or not visible to you.`);

function parseUrl(raw: string): URL {
  try {
    const url = new URL(raw);
    if (url.protocol === "http:" || url.protocol === "https:") return url;
  } catch {
    // Reported below.
  }
  throw new McpRequestError(`Invalid url: "${raw}". Pass the full page URL, e.g. https://shop.example.com/landing.`);
}

interface LinkPage {
  id: string;
  name: string;
  status: string;
  editorType: string;
  publishedData: unknown;
  htmlContent: string | null;
}

const LINK_PAGE_SELECT = { id: true, name: true, status: true, editorType: true, publishedData: true, htmlContent: true } as const;

type LivePagesInput = { days?: number; minVisits?: number; adOnly?: boolean; funnelId?: string; host?: string; limit?: number };

// Live pages before the limit, newest traffic first; funnel memberships only of funnels in `visible`.
async function liveCandidates(input: Omit<LivePagesInput, "limit">, visible: VisibleFunnels) {
  const db = getTenantPrisma();
  const host = input.host?.trim().toLowerCase() || undefined;
  const funnels = await withFollowedDomains(db, (await db.funnel.findMany({ select: { id: true, steps: true, ...FUNNEL_URL_SELECT } })) as FunnelRow[]);
  const funnelUrls = await visibleFunnelUrls(funnels, visible);
  const openedIds = [...funnelUrls].filter(([, urls]) => !host || urls.some((u) => u.host === host)).map(([pageId]) => pageId);
  const onDomain = { domains: { some: host ? { domain: { host } } : {} } };
  const pages = (await db.page.findMany({
    where: { status: "PUBLISHED", ...(openedIds.length > 0 ? { OR: [onDomain, { id: { in: openedIds } }] } : onDomain) },
    select: { id: true, name: true, slug: true },
  })) as Array<{ id: string; name: string; slug: string }>;
  if (input.funnelId && !funnels.some((f) => f.id === input.funnelId)) throw notVisible(`Funnel "${input.funnelId}"`);

  const memberships = membershipsByPage(funnels, visible);
  const membershipOf = (pageId: string): Membership | null => {
    const list = memberships.get(pageId) ?? [];
    return input.funnelId ? list.find((m) => m.funnelId === input.funnelId) ?? null : list[0] ?? null;
  };
  const candidates = pages.filter((p) => (input.funnelId || !visible.all ? membershipOf(p.id) !== null : true));

  const days = input.days ?? 3;
  const sessions = await tenantPageSessions(getCurrentTenantId(), days);
  const minVisits = input.minVisits ?? 1;
  const counted = candidates
    .map((p) => ({ page: p, counts: sessions.get(p.id) ?? { visits: 0, adVisits: 0, lastVisitAt: null } }))
    .filter(({ counts }) => (input.adOnly ? counts.adVisits : counts.visits) >= minVisits)
    .sort(
      (a, b) =>
        (b.counts.lastVisitAt?.getTime() ?? -1) - (a.counts.lastVisitAt?.getTime() ?? -1) ||
        b.counts.visits - a.counts.visits ||
        a.page.name.localeCompare(b.page.name),
    );
  return { days, host, funnels, funnelUrls, memberships, membershipOf, counted };
}

// Every live page in system scope (all funnels, pages in no funnel included), for the daily coverage check.
export async function liveCoveragePages(input: { days: number; minVisits: number }) {
  const { counted, memberships, funnelUrls } = await liveCandidates(input, { all: true });
  const hosts = await loadPageHosts(counted.map((r) => r.page.id));
  return counted.map(({ page }) => ({
    pageId: page.id,
    name: page.name,
    funnelIds: (memberships.get(page.id) ?? []).map((m) => m.funnelId),
    hosts: [...new Set([...(hosts.get(page.id) ?? []), ...(funnelUrls.get(page.id) ?? []).map((u) => u.host)])],
  }));
}

async function listLivePages(input: LivePagesInput) {
  const visible = await callerVisibility();
  if (input.funnelId && !canSee(visible, input.funnelId)) throw notVisible(`Funnel "${input.funnelId}"`);
  const { days, host, funnels, funnelUrls, membershipOf, counted } = await liveCandidates(input, visible);
  const limit = input.limit ?? 200;
  const shown = counted.slice(0, limit);

  const urls = await loadPageEntryUrls(shown.map((r) => r.page.id), host);
  const funnelUrlOn = (pageId: string) => funnelUrls.get(pageId)?.find((u) => !host || u.host === host)?.href;
  for (const { page } of shown) {
    const own = urls.get(page.id);
    const viaFunnel = !own || (host && hostOf(own) !== host) ? funnelUrlOn(page.id) : undefined;
    if (viaFunnel) urls.set(page.id, viaFunnel);
  }
  const pairs = shown.flatMap(({ page }) => {
    const m = membershipOf(page.id);
    return m ? [{ pageId: page.id, funnelId: m.funnelId, host: hostOf(urls.get(page.id)) }] : [];
  });
  const next = await nextStepUrls(pairs, funnels);

  return {
    days,
    pages: shown.map(({ page, counts }) => {
      const url = urls.get(page.id) ?? null;
      const m = membershipOf(page.id);
      return {
        pageId: page.id,
        name: page.name,
        url,
        host: hostOf(url),
        slug: page.slug,
        funnelUrl: (m && funnelUrls.get(page.id)?.find((u) => u.funnelId === m.funnelId)?.href) ?? null,
        funnelId: m?.funnelId ?? null,
        stepSlug: m?.stepSlug ?? null,
        nextStepUrl: m ? next.get(`${page.id}:${m.funnelId}`) ?? null : null,
        visits: counts.visits,
        adVisits: counts.adVisits,
        lastVisitAt: counts.lastVisitAt?.toISOString() ?? null,
      };
    }),
    count: shown.length,
    truncated: counted.length > shown.length,
  };
}

export const LIVE_LINK_KINDS = ["next_step", "internal", "external"] as const;
type LiveLinkKind = (typeof LIVE_LINK_KINDS)[number];

type LiveLinksInput = Omit<LivePagesInput, "limit"> & { kinds?: LiveLinkKind[]; limit?: number };

// The links of every live page as one flat list, so a collection watch can probe each of them.
export const LIVE_LINKS_BATCH = 50;
export const LINKS_CACHE_TTL_MS = 10 * 60_000;
const LINKS_CACHE_MAX = 2000;
type ExtractedLinks = ReturnType<typeof extractPageLinks>;
const linksCache = new Map<string, { at: number; value: ExtractedLinks }>();

export function clearLiveLinksCache(): void {
  linksCache.clear();
}

// Extracted links of one page version, reused across watch runs while the page, its URL, next steps and domains are unchanged.
function cachedLinks(key: string, now: number): ExtractedLinks | undefined {
  const hit = linksCache.get(key);
  if (hit && now - hit.at < LINKS_CACHE_TTL_MS) return hit.value;
  if (hit) linksCache.delete(key);
  return undefined;
}

function storeLinks(key: string, now: number, value: ExtractedLinks): void {
  while (linksCache.size >= LINKS_CACHE_MAX) linksCache.delete(linksCache.keys().next().value!);
  linksCache.set(key, { at: now, value });
}

type LiveLink = { key: string; pageId: string; pageName: string; pageUrl: string | null; url: string; kind: string; source: string };

// The links of every live page as one flat list, so a collection watch can probe each of them.
// Pages are read in batches and reading stops once `limit` links are found.
async function listLiveLinks(input: LiveLinksInput) {
  const { kinds = ["next_step", "internal"], limit = 300, ...pageInput } = input;
  const live = await listLivePages({ ...pageInput, limit: 500 });
  const db = getTenantPrisma();
  const visible = await callerVisibility();
  const [funnels, domains] = (await Promise.all([
    db.funnel.findMany({ select: { id: true, steps: true } }),
    db.domain.findMany({ select: { host: true } }),
  ])) as [FunnelRow[], Array<{ host: string }>];
  const internalHosts = domains.map((d) => d.host);
  const hostsKey = [...internalHosts].sort().join(",");
  const memberships = membershipsByPage(funnels, visible);
  const tenantId = getCurrentTenantId();
  const wanted = new Set<string>(kinds);
  const links: LiveLink[] = [];
  let truncated = live.truncated;
  let processed = 0;

  for (let i = 0; i < live.pages.length && links.length < limit; i += LIVE_LINKS_BATCH) {
    const batch = live.pages.slice(i, i + LIVE_LINKS_BATCH);
    const pairs = batch.flatMap((p) => (memberships.get(p.pageId) ?? []).map((m) => ({ pageId: p.pageId, funnelId: m.funnelId, host: p.host })));
    const [next, versions] = await Promise.all([
      nextStepUrls(pairs, funnels),
      db.page.findMany({ where: { id: { in: batch.map((p) => p.pageId) } }, select: { id: true, updatedAt: true } }) as Promise<Array<{ id: string; updatedAt: Date }>>,
    ]);
    const versionOf = new Map(versions.filter((v) => v.updatedAt).map((v) => [v.id, new Date(v.updatedAt).getTime()]));
    const now = Date.now();
    const prepared = batch.map((p) => {
      const nextSteps = (memberships.get(p.pageId) ?? []).flatMap((m) => {
        const url = next.get(`${p.pageId}:${m.funnelId}`);
        return url ? [{ url, source: `funnel:${m.funnelId}` }] : [];
      });
      const version = versionOf.get(p.pageId);
      const key = version === undefined ? null : JSON.stringify([tenantId, p.pageId, version, p.url, hostsKey, nextSteps]);
      return { page: p, nextSteps, key, hit: key ? cachedLinks(key, now) : undefined };
    });
    const missing = prepared.filter((x) => !x.hit).map((x) => x.page.pageId);
    const docs = missing.length
      ? ((await db.page.findMany({
          where: { id: { in: missing } },
          select: { id: true, editorType: true, publishedData: true, htmlContent: true },
        })) as Array<Pick<LinkPage, "id" | "editorType" | "publishedData" | "htmlContent">>)
      : [];
    const docById = new Map(docs.map((d) => [d.id, d]));

    for (const { page: p, nextSteps, key, hit } of prepared) {
      if (links.length >= limit) break;
      processed++;
      let extracted = hit;
      if (!extracted) {
        const doc = docById.get(p.pageId);
        if (!doc) continue;
        extracted = extractPageLinks({ pageUrl: p.url, internalHosts, editorType: doc.editorType, publishedData: doc.publishedData, htmlContent: doc.htmlContent, nextSteps });
        if (key) storeLinks(key, now, extracted);
      }
      if (extracted.truncated) truncated = true;
      for (const link of extracted.links) {
        if (!wanted.has(link.kind)) continue;
        if (links.length >= limit) {
          truncated = true;
          break;
        }
        links.push({ key: `${p.pageId}|${link.url}`, pageId: p.pageId, pageName: p.name, pageUrl: p.url, url: link.url, kind: link.kind, source: link.source });
      }
    }
  }
  // Pages never read once the limit was reached may hold more links.
  if (processed < live.pages.length) truncated = true;
  return { days: live.days, pages: live.pages.length, links, count: links.length, truncated };
}

export function pageStructureTools(): AnyMcpToolDefinition[] {
  return [
    {
      name: "list_live_pages",
      title: "List live pages",
      description:
        "Published pages attached to a domain, or opened by a funnel's own URL, that had storefront sessions in the last `days` (1-30, default 3), newest traffic first. Each: pageId, name, url (on its default domain, or on `host` when given; the funnel's own URL when the page has no address there), host, slug, funnelUrl (the own URL of funnelId when it opens this page, else null), funnelId and stepSlug (first funnel you can see that contains the page, null when in none), nextStepUrl (where the funnel CTA goes, null when there is no next step), visits (sessions), adVisits (sessions of visitors who arrived with an ad click id from a non-datacenter network) and lastVisitAt. Counts read up to 1000 sessions per page, so higher numbers mean at least that. minVisits (default 1; 0 lists every live page) applies to visits, or to adVisits when adOnly is true. Optional funnelId and host narrow the list; at most `limit` (default 200, max 500) pages, truncated: true when cut. Only pages in funnels you can see are listed when your access is limited to some funnels.",
      requiredFeature: "PAGES",
      writeAccess: false,
      respectsFunnelVisibility: true,
      inputSchema: z
        .object({
          days: z.number().int().min(1).max(30).optional(),
          minVisits: z.number().int().min(0).optional(),
          adOnly: z.boolean().optional(),
          funnelId: z.string().optional(),
          host: z.string().optional(),
          limit: z.number().int().min(1).max(500).optional(),
        })
        .strict(),
      handler: (input) => listLivePages(input),
    },
    {
      name: "list_live_links",
      title: "List live links",
      description:
        "The outgoing links of every live page (the pages list_live_pages returns for the same days, minVisits, adOnly, funnelId and host) as one flat list, newest traffic first, so a collection watch can probe each link: forEach { tool: \"list_live_links\", key: \"key\" } with probe_url { url: \"$item.url\" }. Each: key (pageId|url), pageId, pageName, pageUrl, url, kind and source, as get_page_links reports them (published version; links built by page scripts at runtime are not visible). kinds (default next_step and internal; external allowed) filters by kind. One item per page and URL; at most `limit` (default 300, max 500) links over at most 500 pages; links past the limit are not returned and truncated: true says so. Pages are read until the limit is reached, and the links of an unchanged page are reused for 10 minutes. Only pages in funnels you can see are included when your access is limited to some funnels.",
      requiredFeature: "PAGES",
      writeAccess: false,
      respectsFunnelVisibility: true,
      inputSchema: z
        .object({
          days: z.number().int().min(1).max(30).optional(),
          minVisits: z.number().int().min(0).optional(),
          adOnly: z.boolean().optional(),
          kinds: z.array(z.enum(LIVE_LINK_KINDS)).min(1).max(3).optional(),
          funnelId: z.string().optional(),
          host: z.string().optional(),
          limit: z.number().int().min(1).max(500).optional(),
        })
        .strict(),
      handler: (input) => listLiveLinks(input),
    },
    {
      name: "get_page_links",
      title: "Get page links",
      description:
        "Outgoing links of the PUBLISHED version of one page, given pageId or its full url. Each link: url (absolute, relative hrefs resolved against the page URL, #fragment removed), kind (next_step = the funnel CTA target, one per funnel you can see that contains the page; internal = one of your domains; external) and source (funnel:<id>, the component and prop such as Button.href, or html:a / html:form). Found by reading every href-like prop (href, link, url and props ending in Href, Url or Link, not images or media) of the Puck document, or <a href> and <form action> of HTML pages. Also reads <a href> inside rich-text props and markdown links in text props. Best effort: links that page scripts build at runtime (for example plugin buttons that store only a link id, such as affiliate offer buttons) are not visible here (use render_page for final navigation). mailto:, tel: and #anchors are left out; at most 200 links, deduplicated (truncated: true when cut). An unpublished page returns published: false and no links.",
      requiredFeature: "PAGES",
      writeAccess: false,
      respectsFunnelVisibility: true,
      inputSchema: z.object({ pageId: z.string().min(1).optional(), url: z.string().min(1).optional() }).strict(),
      async handler(input) {
        if (!!input.pageId === !!input.url) throw new McpRequestError("Pass exactly one of pageId or url.");
        const visible = await callerVisibility();
        const db = getTenantPrisma();

        let page: LinkPage | null;
        let pageUrl: string | null;
        let urlFunnelId: string | null = null;
        if (input.url) {
          const url = parseUrl(input.url);
          const slug = url.pathname.replace(/^\/+/, "");
          page = (await findPublishedPageByHost(url.hostname.toLowerCase(), slug)) as LinkPage | null;
          if (!page) {
            const entry = await findFunnelEntryByUrl(url.hostname, slug);
            urlFunnelId = entry?.funnelId ?? null;
            page = entry && ((await db.page.findFirst({ where: { id: entry.pageId, status: "PUBLISHED" }, select: LINK_PAGE_SELECT })) as LinkPage | null);
          }
          if (!page) throw new McpNotFoundError(`No published page at ${url.origin}${url.pathname}.`);
          pageUrl = `${url.origin}${url.pathname}`;
        } else {
          page = (await db.page.findFirst({
            where: { id: input.pageId },
            select: LINK_PAGE_SELECT,
          })) as LinkPage | null;
          if (!page) throw visible.all ? new McpNotFoundError(`Page "${input.pageId}" not found.`) : notVisible(`Page "${input.pageId}"`);
          pageUrl = (await loadPageEntryUrls([page.id])).get(page.id) ?? null;
        }

        const funnels = await withFollowedDomains(db, (await db.funnel.findMany({ select: { id: true, steps: true, ...FUNNEL_URL_SELECT } })) as FunnelRow[]);
        pageUrl ??= (await visibleFunnelUrls(funnels, visible)).get(page.id)?.[0].href ?? null;
        const memberships = (membershipsByPage(funnels, visible).get(page.id) ?? []).filter((m) => !urlFunnelId || m.funnelId === urlFunnelId);
        if (!visible.all && memberships.length === 0) throw notVisible(`Page "${input.pageId ?? input.url}"`);

        const base = { pageId: page.id, name: page.name, url: pageUrl, editorType: page.editorType };
        if (page.status !== "PUBLISHED") return { ...base, published: false, links: [], truncated: false };

        const host = hostOf(pageUrl);
        const [domains, next] = await Promise.all([
          db.domain.findMany({ select: { host: true } }) as Promise<Array<{ host: string }>>,
          nextStepUrls(memberships.map((m) => ({ pageId: page.id, funnelId: m.funnelId, host })), funnels),
        ]);
        const nextSteps = memberships.flatMap((m) => {
          const url = next.get(`${page.id}:${m.funnelId}`);
          return url ? [{ url, source: `funnel:${m.funnelId}` }] : [];
        });
        const { links, truncated } = extractPageLinks({
          pageUrl,
          internalHosts: domains.map((d) => d.host),
          editorType: page.editorType,
          publishedData: page.publishedData,
          htmlContent: page.htmlContent,
          nextSteps,
        });
        return { ...base, published: true, links, truncated };
      },
    },
  ];
}
