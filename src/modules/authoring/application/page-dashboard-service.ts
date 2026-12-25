import { PAGE_NAME_MAX, PAGE_SLUG_MAX } from '@/contracts/pages';
import { auditOnlyRead, diffFields, recordAudit } from '@/lib/audit/record';
import { auditHashOrNull, auditPagesBefore, prefixFields } from '@/lib/audit/snapshot';
import type { AuditChange, AuditContextInput, AuditPageRef } from '@/lib/audit/types';
import { createLogger } from '@/lib/logger';
import { contentLinkUrls, diffLinkUrls } from '@/lib/pages/page-links';
import type { PageType } from '../domain/page';
import {
  checkoutEntryMessage,
  checkoutEntryOffDomain,
  chooseDefaultDomainId,
  findPostCheckoutCoverageViolation,
  postCheckoutCoverageMessage,
  type CoveragePage,
  type DomainRef,
  type PostCheckoutCoverageViolation,
} from '../domain/page-domains';

export type PageStatus = 'DRAFT' | 'PUBLISHED';
export type PageEditorType = 'PUCK' | 'HTML' | 'GRAPESJS';

export interface PageRowBase {
  id: string;
  name: string;
  slug: string;
  type: string;
  status: string;
  editorType: string;
  createdAt: Date;
  updatedAt: Date;
  lockedAt?: Date | null;
}

export interface PageDashboardRow extends PageRowBase {
  domains: DomainRef[];
}

export interface PageDetailBase extends PageRowBase {
  templateName: string | null;
  draftData: unknown;
  publishedData: unknown;
  htmlContent: string | null;
  draftHtml: string | null;
  draftSettings: unknown;
  settings: unknown;
  meta: unknown;
  planContent: unknown;
  publishedAt: Date | null;
}

export interface PageDetailRow extends PageDetailBase {
  domains: DomainRef[];
}

export interface PageFunnelBinding {
  pageId: string;
  funnelId: string;
  funnelName: string;
}

export interface PageListQuery {
  search?: string;
  type?: string;
  status?: string;
  /** A domain id, or 'none' for pages with no domain. */
  domainId?: string;
  /** A funnel id, or 'none' for pages that are not a step of any funnel. */
  funnelId?: string;
  page?: number;
  perPage?: number;
}

export interface PageListResult {
  items: PageDashboardRow[];
  total: number;
  page: number;
  perPage: number;
  totalPages: number;
  bindings: PageFunnelBinding[];
}

export interface CreatePageInput {
  name: string;
  slug: string;
  type: PageType;
  editorType?: PageEditorType;
  templateName?: string;
  draftData?: unknown;
  publishedData?: unknown;
  status?: PageStatus;
  meta?: unknown;
  settings?: unknown;
  planContent?: unknown;
  domainIds?: string[];
  /** Must be one of the resulting domains; omitted means keep or pick by the default rule. */
  defaultDomainId?: string;
}

export interface CopyPageInput {
  sourcePageId: string;
  name?: string;
  slug?: string;
  targetPageId?: string;
}

export interface UpdatePageInput {
  name?: string;
  slug?: string;
  status?: PageStatus;
  draftData?: unknown;
  publishedData?: unknown;
  htmlContent?: string;
  draftHtml?: string;
  draftSettings?: unknown;
  settings?: unknown;
  meta?: unknown;
  planContent?: unknown;
  domainIds?: string[];
  defaultDomainId?: string;
}

export interface DomainSummary {
  id: string;
  host: string;
  isPrimary: boolean;
  pageCount: number;
}

export interface AttachResult {
  attached: string[];
  /** funnelName is set when the address is a funnel's URL rather than another page's. */
  conflicts: Array<{ pageId: string; slug: string; pageName: string; funnelName?: string }>;
}

export interface SlugConflict {
  host: string;
  pageName?: string;
  funnelName?: string;
}

export interface FunnelCoverage {
  funnelName: string;
  /** In funnel step order. */
  pages: CoveragePage[];
  /** Domain of the funnel's own URL, if it has one. */
  urlDomain?: { id: string; host: string } | null;
}

export interface PageDomainPort {
  listForPages(pageIds: string[]): Promise<Map<string, DomainRef[]>>;
  listDomains(): Promise<DomainSummary[]>;
  /** Primary domain, else the earliest created one; null when the tenant has no domain. */
  defaultDomainId(): Promise<string | null>;
  findSlugConflicts(slug: string, domainIds: string[], exceptPageId?: string): Promise<SlugConflict[]>;
  /** attach and detach also keep exactly one default per affected page that has domains. */
  attach(domainId: string, pageIds: string[]): Promise<AttachResult>;
  detach(domainId: string, pageIds: string[]): Promise<void>;
  funnelCoveragePages(pageId: string): Promise<FunnelCoverage[]>;
}

// Experiment arms live in another module; composition adapts them. Returns a user-facing message
// when moving the changed pages from `before` to `after` domain sets leaves an arm's variant
// missing an entry-page domain. `before` is the pre-write snapshot, since attach checks after writing.
export interface ExperimentArmCoveragePort {
  violationAfter(before: Map<string, DomainRef[]>, after: Map<string, DomainRef[]>): Promise<string | null>;
}

// create/update/copyToNew write the page and its PageDomain rows in one transaction, so the
// (domainId, slug) unique index is the final guard; a violation surfaces as PageSlugConflictError.
// The same transaction marks defaultDomainId (or the default rule's pick) as the only default row.
export interface PageDashboardRepositoryPort {
  list(query: PageListQuery): Promise<{ items: PageRowBase[]; total: number }>;
  funnelBindings(pageIds: string[]): Promise<PageFunnelBinding[]>;
  findDetail(pageId: string): Promise<PageDetailBase | null>;
  create(input: CreatePageInput): Promise<PageDetailBase>;
  update(pageId: string, input: UpdatePageInput): Promise<PageDetailBase>;
  copyToNew(source: PageDetailBase, name: string, slug: string, domainIds: string[], defaultDomainId: string | null): Promise<PageDetailBase>;
  copyOnto(source: PageDetailBase, targetPageId: string): Promise<PageDetailBase | null>;
  delete(pageId: string): Promise<boolean>;
  invalidateCache(pageId: string, slug: string, hosts: string[]): Promise<void>;
  invalidateTenantCaches(): Promise<void>;
}

export class PageSlugConflictError extends Error {
  constructor(readonly slug: string) {
    super(`Slug "${slug}" is already used`);
  }
}

export class PageDashboardError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function assertLengths(name: string | undefined, slug: string | undefined): void {
  if (name !== undefined && name.length > PAGE_NAME_MAX) {
    throw new PageDashboardError(400, `Name must be at most ${PAGE_NAME_MAX} characters`);
  }
  if (slug !== undefined && slug.length > PAGE_SLUG_MAX) {
    throw new PageDashboardError(400, `Slug must be at most ${PAGE_SLUG_MAX} characters`);
  }
}

const PAGE_TYPES: PageType[] = ['checkout', 'thankyou', 'upsell', 'error', 'custom'];
const EDITOR_TYPES: PageEditorType[] = ['PUCK', 'HTML', 'GRAPESJS'];

function hostsOf(...lists: DomainRef[][]): string[] {
  return [...new Set(lists.flat().map((d) => d.host))];
}

function defaultIdOf(domains: DomainRef[]): string | null {
  return domains.find((d) => d.isDefault)?.id ?? null;
}

function withDefault(domains: DomainRef[], defaultId: string | null): DomainRef[] {
  return domains.map((d) => ({ ...d, isDefault: d.id === defaultId }));
}

function assertDefaultIn(defaultDomainId: string | undefined, domains: DomainRef[]): void {
  if (defaultDomainId !== undefined && !domains.some((d) => d.id === defaultDomainId)) {
    throw new PageDashboardError(400, 'Default domain must be one of the page domains');
  }
}

function sameDomainSet(a: DomainRef[], b: DomainRef[]): boolean {
  const ids = new Set(a.map((d) => d.id));
  return a.length === b.length && b.every((d) => ids.has(d.id));
}

// A change is rejected only when it adds a missing host to a checkout/step pair, so a funnel that
// was already incomplete does not block unrelated edits.
function introducedViolation(before: CoveragePage[], after: CoveragePage[], changed: Set<string>): PostCheckoutCoverageViolation | null {
  for (let i = 0; i < after.length; i++) {
    for (let j = i + 1; j < after.length; j++) {
      if (!changed.has(after[i].id) && !changed.has(after[j].id)) continue;
      const next = findPostCheckoutCoverageViolation([after[i], after[j]]);
      if (!next) continue;
      const prev = findPostCheckoutCoverageViolation([before[i], before[j]]);
      const had = new Set(prev?.missing ?? []);
      if (next.missing.some((h) => !had.has(h))) return next;
    }
  }
  return null;
}

const contentHash = (p: PageDetailBase) => auditHashOrNull({ draftData: p.draftData ?? null, draftHtml: p.draftHtml ?? null });
const liveHash = (p: PageDetailBase) =>
  auditHashOrNull({ publishedData: p.publishedData ?? null, htmlContent: p.htmlContent ?? null, settings: p.settings ?? null });
const hostList = (domains: DomainRef[]) => domains.map((d) => d.host).sort().join(', ');
// Live columns are served without a publish step, so writing them is logged as a publish.
const DRAFT_FIELDS = ['draftData', 'draftHtml'] as const;
const LIVE_FIELDS = ['publishedData', 'htmlContent', 'settings'] as const;

const log = createLogger('PageDashboard');
const LINK_LIST_MAX = 200;
const LINK_URL_MAX = 150;

function pageUrlOf(p: PageDetailRow): string | null {
  const domain = p.domains.find((d) => d.isDefault) ?? p.domains[0];
  return domain ? `https://${domain.host}/${p.slug.replace(/^\/+/, '')}` : null;
}

function liveLinks(p: PageDetailBase, pageUrl: string | null): string[] {
  return contentLinkUrls({ pageUrl, editorType: p.editorType, publishedData: p.publishedData, htmlContent: p.htmlContent });
}

// Links are public on the live page, so the list is stored as JSON rather than URL-redacted text.
function linkList(all: string[]): string {
  const urls = all.map((u) => (u.length > LINK_URL_MAX ? `${u.slice(0, LINK_URL_MAX - 3)}...` : u));
  const shown: string[] = [];
  for (const url of urls) {
    const rest = urls.length - shown.length - 1;
    const next = [...shown, url, ...(rest > 0 ? [`+${rest} more`] : [])];
    if (JSON.stringify(next).length > LINK_LIST_MAX) break;
    shown.push(url);
  }
  const more = urls.length - shown.length;
  return JSON.stringify(more > 0 ? [...shown, `+${more} more`] : shown);
}

// Both versions resolve against the page's current URL, so a slug or domain change alone is not a link change.
// Without a previous live version (first publish, republish) the page.published entry stands alone.
function recordLinksChanged(existing: PageDetailBase, updated: PageDetailRow): void {
  if (existing.status !== 'PUBLISHED' || updated.status !== 'PUBLISHED') return;
  try {
    const pageUrl = pageUrlOf(updated);
    const { added, removed } = diffLinkUrls(liveLinks(existing, pageUrl), liveLinks(updated, pageUrl));
    if (added.length === 0 && removed.length === 0) return;
    const changes: AuditChange[] = [];
    if (added.length) changes.push({ field: 'links.added', before: null, after: linkList(added) });
    if (removed.length) changes.push({ field: 'links.removed', before: linkList(removed), after: null });
    recordAudit({
      action: 'page.links_changed',
      entityType: 'page',
      entityId: updated.id,
      entityLabel: updated.name,
      summary: `Links of page "${updated.name}" changed: ${added.length} added, ${removed.length} removed`,
      changes,
      context: { pageIds: [updated.id] },
    });
  } catch (error) {
    log.warn('page links not compared', { pageId: updated.id, error });
  }
}

function settingsFields(p: PageDetailBase, input: UpdatePageInput): Record<string, unknown> {
  return {
    ...(input.name !== undefined ? { name: p.name } : {}),
    ...(input.meta !== undefined ? prefixFields('meta', p.meta) : {}),
    ...(input.draftSettings !== undefined && input.settings === undefined ? { settings: auditHashOrNull(p.draftSettings) } : {}),
    ...(input.planContent !== undefined ? { planContent: auditHashOrNull(p.planContent) } : {}),
  };
}

function refsFor(context: AuditContextInput, pageId: string): AuditContextInput {
  const ref: AuditPageRef | undefined = context.pageRefs?.find((r) => r.pageId === pageId);
  return ref ? { pageIds: [pageId], pageRefs: [ref] } : { pageIds: [pageId] };
}

// Batch attach and detach do not load page names; the entry's context carries the page URL.
function recordDomainsChanged(page: { id: string; name?: string }, before: DomainRef[], after: DomainRef[], context: AuditContextInput): void {
  const changes = diffFields(
    { domains: hostList(before), defaultDomain: before.find((d) => d.isDefault)?.host ?? null },
    { domains: hostList(after), defaultDomain: after.find((d) => d.isDefault)?.host ?? null },
  );
  if (changes.length === 0) return;
  recordAudit({
    action: 'page.domains_changed',
    entityType: 'page',
    entityId: page.id,
    entityLabel: page.name ?? null,
    summary: `Domains of page ${page.name ? `"${page.name}"` : page.id} changed to ${hostList(after) || 'none'}`,
    changes,
    context: refsFor(context, page.id),
  });
}

export const NO_DOMAIN_MESSAGE = 'Add a domain under Pages > Domains before creating pages';

export class PageDashboardService {
  constructor(
    private readonly deps: {
      pages: PageDashboardRepositoryPort;
      pageDomains: PageDomainPort;
      armCoverage?: ExperimentArmCoveragePort;
    },
  ) {}

  async list(query: PageListQuery): Promise<PageListResult> {
    const page = Math.max(1, query.page ?? 1);
    const perPage = Math.min(100, Math.max(1, query.perPage ?? 20));
    const { items, total } = await this.deps.pages.list({ ...query, page, perPage });
    const totalPages = Math.max(1, Math.ceil(total / perPage));
    const ids = items.map((p) => p.id);
    const bindings = items.length ? await this.deps.pages.funnelBindings(ids) : [];
    const domains = await this.deps.pageDomains.listForPages(ids);
    return {
      items: items.map((p) => ({ ...p, domains: domains.get(p.id) ?? [] })),
      total,
      page,
      perPage,
      totalPages,
      bindings,
    };
  }

  async get(pageId: string): Promise<PageDetailRow> {
    const row = await this.deps.pages.findDetail(pageId);
    if (!row) throw new PageDashboardError(404, 'Page not found');
    return this.withDomains(row);
  }

  listDomains(): Promise<DomainSummary[]> {
    return this.deps.pageDomains.listDomains();
  }

  private async assertTenantHasDomain(): Promise<void> {
    if ((await this.deps.pageDomains.listDomains()).length === 0) throw new PageDashboardError(409, NO_DOMAIN_MESSAGE);
  }

  async create(input: CreatePageInput): Promise<PageDetailRow> {
    const name = input.name?.trim();
    const slug = input.slug?.trim();
    if (!name) throw new PageDashboardError(400, 'Name is required');
    if (!slug) throw new PageDashboardError(400, 'Slug is required');
    assertLengths(name, slug);
    if (!PAGE_TYPES.includes(input.type)) throw new PageDashboardError(400, 'Invalid page type');
    const editorType = input.editorType ?? 'PUCK';
    if (!EDITOR_TYPES.includes(editorType)) throw new PageDashboardError(400, 'Invalid editor type');
    const fallback = await this.deps.pageDomains.defaultDomainId();
    if (!fallback) await this.assertTenantHasDomain();
    const requested = input.domainIds ?? (fallback ? [fallback] : []);
    const resolved = await this.resolveDomains(requested, []);
    assertDefaultIn(input.defaultDomainId, resolved);
    const defaultDomainId = chooseDefaultDomainId({ currentDefaultId: input.defaultDomainId ?? null, attached: resolved });
    const domainIds = resolved.map((d) => d.id);
    await this.assertSlugFree(slug, domainIds);
    const row = await this.mapSlugConflict(slug, domainIds, undefined, () =>
      this.deps.pages.create({
        name,
        slug,
        type: input.type,
        editorType,
        templateName: input.templateName,
        draftData: input.draftData,
        publishedData: input.publishedData,
        status: input.status,
        meta: input.meta,
        settings: input.settings,
        planContent: input.planContent,
        domainIds,
        defaultDomainId: defaultDomainId ?? undefined,
      }),
    );
    const created = await this.withDomains(row);
    if (input.status === 'PUBLISHED') {
      await this.deps.pages.invalidateCache(created.id, created.slug, hostsOf(created.domains));
    }
    recordAudit({
      action: 'page.created',
      entityType: 'page',
      entityId: created.id,
      entityLabel: created.name,
      summary: `Created page "${created.name}"`,
      changes: diffFields({}, { slug: created.slug, type: created.type, status: created.status, domains: hostList(created.domains) || null }),
      context: { pageIds: [created.id] },
    });
    return created;
  }

  async update(pageId: string, input: UpdatePageInput): Promise<PageDetailRow> {
    const existing = await this.deps.pages.findDetail(pageId);
    if (!existing) throw new PageDashboardError(404, 'Page not found');
    const current = await this.domainsOf(pageId);
    const slug = input.slug ?? existing.slug;
    assertLengths(input.name, input.slug);
    const slugChanged = slug !== existing.slug;
    const resolved = input.domainIds === undefined ? current : await this.resolveDomains(input.domainIds, current);
    assertDefaultIn(input.defaultDomainId, resolved);
    const currentDefault = defaultIdOf(current);
    const nextDefault = chooseDefaultDomainId({ currentDefaultId: input.defaultDomainId ?? currentDefault, attached: resolved });
    const next = withDefault(resolved, nextDefault);
    const domainsChanged = !sameDomainSet(current, next);
    const defaultChanged = nextDefault !== currentDefault;
    const domainIds = next.map((d) => d.id);

    if (slugChanged || domainsChanged) await this.assertSlugFree(slug, domainIds, pageId);
    if (domainsChanged) {
      const changes = new Map([[pageId, next]]);
      await this.assertCoverage(changes);
      await this.assertArmCoverage(new Map([[pageId, current]]), changes);
    }

    const { domainIds: _ignored, defaultDomainId: _default, ...rest } = input;
    const patch: UpdatePageInput = { ...rest };
    if (domainsChanged) patch.domainIds = domainIds;
    if (defaultChanged && nextDefault) patch.defaultDomainId = nextDefault;
    const before = slugChanged || domainsChanged || defaultChanged ? await auditPagesBefore([pageId]) : { pageIds: [pageId] };
    const updated = await this.mapSlugConflict(slug, domainIds, pageId, () => this.deps.pages.update(pageId, patch));
    const hosts = hostsOf(current, next);
    if (slugChanged) await this.deps.pages.invalidateCache(pageId, existing.slug, hosts);
    await this.deps.pages.invalidateCache(pageId, updated.slug, hosts);
    if (domainsChanged || slugChanged || defaultChanged) await this.deps.pages.invalidateTenantCaches();
    const result = await this.withDomains(updated);
    this.recordUpdate(existing, result, input, current, before);
    return result;
  }

  private recordUpdate(existing: PageDetailBase, updated: PageDetailRow, input: UpdatePageInput, domainsBefore: DomainRef[], before: AuditContextInput): void {
    const page = { entityType: 'page', entityId: updated.id, entityLabel: updated.name, context: { pageIds: [updated.id] } };
    const label = `"${updated.name}"`;
    if (DRAFT_FIELDS.some((f) => input[f] !== undefined) && contentHash(existing) !== contentHash(updated)) {
      recordAudit({
        ...page,
        action: 'page.content_saved',
        summary: `Saved content of page ${label}`,
        changes: [{ field: 'content', before: contentHash(existing), after: contentHash(updated) }],
        coalesce: true,
      });
    }
    if (input.status === 'PUBLISHED') {
      recordAudit({
        ...page,
        action: 'page.published',
        summary: `Published page ${label}`,
        changes: diffFields({ status: existing.status, published: liveHash(existing) }, { status: updated.status, published: liveHash(updated) }),
      });
      recordLinksChanged(existing, updated);
    } else if (LIVE_FIELDS.some((f) => input[f] !== undefined) && liveHash(existing) !== liveHash(updated)) {
      recordAudit({
        ...page,
        action: 'page.published',
        summary: `Changed the live content of page ${label}`,
        changes: [{ field: 'published', before: liveHash(existing), after: liveHash(updated) }],
      });
      recordLinksChanged(existing, updated);
    }
    if (input.status === 'DRAFT' && existing.status === 'PUBLISHED') {
      recordAudit({ ...page, action: 'page.unpublished', summary: `Unpublished page ${label}`, changes: [{ field: 'status', before: existing.status, after: updated.status }] });
    }
    if (updated.slug !== existing.slug) {
      recordAudit({
        ...page,
        action: 'page.slug_changed',
        summary: `Changed slug of page ${label} from /${existing.slug} to /${updated.slug}`,
        changes: [{ field: 'slug', before: existing.slug, after: updated.slug }],
        context: before,
      });
    }
    recordDomainsChanged(updated, domainsBefore, updated.domains, before);
    const changes = diffFields(settingsFields(existing, input), settingsFields(updated, input));
    if (changes.length > 0) {
      recordAudit({ ...page, action: 'page.updated', summary: `Updated settings of page ${label}`, changes });
    }
  }

  async copy(input: CopyPageInput): Promise<PageDetailRow> {
    if (!input.sourcePageId) throw new PageDashboardError(400, 'Source page ID is required');
    const source = await this.deps.pages.findDetail(input.sourcePageId);
    if (!source) throw new PageDashboardError(404, 'Source page not found');

    if (input.targetPageId) {
      const targetPageId = input.targetPageId;
      const previous = await auditOnlyRead(() => this.deps.pages.findDetail(targetPageId), null);
      const updated = await this.deps.pages.copyOnto(source, input.targetPageId);
      if (!updated) throw new PageDashboardError(404, 'Target page not found');
      const target = await this.withDomains(updated);
      await this.deps.pages.invalidateCache(target.id, target.slug, hostsOf(target.domains));
      recordAudit({
        action: 'page.content_saved',
        entityType: 'page',
        entityId: target.id,
        entityLabel: target.name,
        summary: `Replaced page "${target.name}" with a copy of "${source.name}"`,
        changes: [
          { field: 'content', before: previous ? contentHash(previous) : null, after: contentHash(target) },
          { field: 'copiedFrom', before: null, after: source.id },
        ],
        context: { pageIds: [target.id] },
      });
      return target;
    }

    await this.assertTenantHasDomain();
    const sourceDomains = await this.domainsOf(source.id);
    const domainIds = sourceDomains.map((d) => d.id);
    const defaultDomainId = chooseDefaultDomainId({ currentDefaultId: defaultIdOf(sourceDomains), attached: sourceDomains });
    const name = input.name?.trim() || `${(source.name || source.slug).slice(0, PAGE_NAME_MAX - 7)} (Copy)`;
    const requestedSlug = input.slug?.trim();
    assertLengths(name, requestedSlug || undefined);
    if (requestedSlug) await this.assertSlugFree(requestedSlug, domainIds);
    const slug = requestedSlug || (await this.uniqueCopySlug(source.slug, domainIds));
    const row = await this.mapSlugConflict(slug, domainIds, undefined, () =>
      this.deps.pages.copyToNew(source, name, slug, domainIds, defaultDomainId),
    );
    const copy = await this.withDomains(row);
    recordAudit({
      action: 'page.created',
      entityType: 'page',
      entityId: copy.id,
      entityLabel: copy.name,
      summary: `Copied page "${source.name}" to "${copy.name}"`,
      changes: diffFields({}, { slug: copy.slug, type: copy.type, copiedFrom: source.id }),
      context: { pageIds: [copy.id] },
    });
    return copy;
  }

  async delete(pageId: string): Promise<void> {
    const existing = await this.deps.pages.findDetail(pageId);
    if (!existing) throw new PageDashboardError(404, 'Page not found');
    const hosts = hostsOf(await this.domainsOf(pageId));
    const before = await auditPagesBefore([pageId]);
    await this.deps.pages.delete(pageId);
    await this.deps.pages.invalidateCache(pageId, existing.slug, hosts);
    await this.deps.pages.invalidateTenantCaches();
    recordAudit({
      action: 'page.deleted',
      entityType: 'page',
      entityId: pageId,
      entityLabel: existing.name,
      summary: `Deleted page "${existing.name}"`,
      changes: [{ field: 'slug', before: existing.slug, after: null }],
      context: before,
    });
  }

  async attachToDomain(domainId: string, pageIds: string[]): Promise<AttachResult> {
    const domain = await this.requireDomain(domainId);
    const current = await this.deps.pageDomains.listForPages(pageIds);
    // Snapshot before attaching: which pages land depends on slug conflicts, so coverage is judged
    // on the landed set and the batch is rolled back if that set breaks a funnel.
    const funnels = await this.loadCoverage([...current.keys()]);
    const before = await auditPagesBefore(pageIds);
    const result = await this.deps.pageDomains.attach(domainId, pageIds);
    const added = result.attached.filter((id) => !(current.get(id) ?? []).some((d) => d.id === domainId));
    const changes = new Map(
      added.map((id) => {
        const before = current.get(id) ?? [];
        const ref: DomainRef = { id: domain.id, host: domain.host, isPrimary: domain.isPrimary, isDefault: before.length === 0, attachedAt: new Date() };
        return [id, [...before, ref]];
      }),
    );
    try {
      this.checkCoverage(funnels, changes);
      await this.assertArmCoverage(new Map(added.map((id) => [id, current.get(id) ?? []])), changes);
    } catch (err) {
      if (added.length) await this.deps.pageDomains.detach(domainId, added);
      throw err;
    } finally {
      await this.deps.pages.invalidateTenantCaches();
    }
    await this.recordDomainMoves(added, current, before);
    return result;
  }

  async detachFromDomain(domainId: string, pageIds: string[]): Promise<void> {
    const domain = await this.requireDomain(domainId);
    const current = await this.deps.pageDomains.listForPages(pageIds);
    const changes = new Map([...current].map(([id, refs]) => [id, refs.filter((d) => d.id !== domainId)]));
    await this.assertCoverage(changes);
    await this.assertArmCoverage(current, changes);
    const before = await auditPagesBefore(pageIds, domain.host);
    await this.deps.pageDomains.detach(domainId, pageIds);
    await this.deps.pages.invalidateTenantCaches();
    await this.recordDomainMoves([...current.keys()], current, before);
  }

  private async recordDomainMoves(pageIds: string[], beforeDomains: Map<string, DomainRef[]>, before: AuditContextInput): Promise<void> {
    if (pageIds.length === 0) return;
    const after = await auditOnlyRead(() => this.deps.pageDomains.listForPages(pageIds), null);
    if (!after) return;
    for (const id of pageIds) recordDomainsChanged({ id }, beforeDomains.get(id) ?? [], after.get(id) ?? [], before);
  }

  private async withDomains<T extends PageDetailBase>(row: T): Promise<T & { domains: DomainRef[] }> {
    return { ...row, domains: await this.domainsOf(row.id) };
  }

  private async domainsOf(pageId: string): Promise<DomainRef[]> {
    return (await this.deps.pageDomains.listForPages([pageId])).get(pageId) ?? [];
  }

  private async requireDomain(domainId: string): Promise<DomainSummary> {
    const domain = (await this.deps.pageDomains.listDomains()).find((d) => d.id === domainId);
    if (!domain) throw new PageDashboardError(404, 'Domain not found');
    return domain;
  }

  private async resolveDomains(domainIds: string[], current: DomainRef[]): Promise<DomainRef[]> {
    const ids = [...new Set(domainIds)];
    if (ids.length === 0) return [];
    const all = new Map((await this.deps.pageDomains.listDomains()).map((d) => [d.id, d]));
    const now = new Date();
    return ids.map((id) => {
      const kept = current.find((d) => d.id === id);
      if (kept) return kept;
      const d = all.get(id);
      if (!d) throw new PageDashboardError(400, `Unknown domain "${id}"`);
      // A newly attached domain is not the default until chooseDefaultDomainId picks it.
      return { id: d.id, host: d.host, isPrimary: d.isPrimary, isDefault: false, attachedAt: now };
    });
  }

  private async slugConflictMessage(slug: string, domainIds: string[], exceptPageId?: string): Promise<string | null> {
    const [hit] = await this.deps.pageDomains.findSlugConflicts(slug, domainIds, exceptPageId);
    if (!hit) return null;
    const holder = hit.funnelName !== undefined ? `as the URL of funnel "${hit.funnelName}"` : `by page "${hit.pageName}"`;
    return `Slug "${slug}" is already used ${hit.host ? `on ${hit.host} ` : ''}${holder}`;
  }

  private async assertSlugFree(slug: string, domainIds: string[], exceptPageId?: string): Promise<void> {
    const message = await this.slugConflictMessage(slug, domainIds, exceptPageId);
    if (message) throw new PageDashboardError(400, message);
  }

  private async mapSlugConflict<T>(slug: string, domainIds: string[], exceptPageId: string | undefined, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (err) {
      if (!(err instanceof PageSlugConflictError)) throw err;
      const message = await this.slugConflictMessage(slug, domainIds, exceptPageId);
      throw new PageDashboardError(400, message ?? err.message);
    }
  }

  private async assertCoverage(changes: Map<string, DomainRef[]>): Promise<void> {
    this.checkCoverage(await this.loadCoverage([...changes.keys()]), changes);
  }

  private async assertArmCoverage(before: Map<string, DomainRef[]>, after: Map<string, DomainRef[]>): Promise<void> {
    if (!this.deps.armCoverage || after.size === 0) return;
    const message = await this.deps.armCoverage.violationAfter(before, after);
    if (message) throw new PageDashboardError(400, message);
  }

  private async loadCoverage(pageIds: string[]): Promise<FunnelCoverage[]> {
    const seen = new Set<string>();
    const funnels: FunnelCoverage[] = [];
    for (const pageId of pageIds) {
      for (const funnel of await this.deps.pageDomains.funnelCoveragePages(pageId)) {
        const key = `${funnel.funnelName}\u0000${funnel.urlDomain?.id ?? ''}\u0000${funnel.pages.map((p) => p.id).join(',')}`;
        if (seen.has(key)) continue;
        seen.add(key);
        funnels.push(funnel);
      }
    }
    return funnels;
  }

  private checkCoverage(funnels: FunnelCoverage[], changes: Map<string, DomainRef[]>): void {
    if (changes.size === 0) return;
    const changed = new Set(changes.keys());
    for (const funnel of funnels) {
      const after = funnel.pages.map((p) => (changes.has(p.id) ? { ...p, domains: changes.get(p.id)! } : p));
      const violation = introducedViolation(funnel.pages, after, changed);
      if (violation) {
        throw new PageDashboardError(400, `Funnel "${funnel.funnelName}": ${postCheckoutCoverageMessage(violation)}`);
      }
      const { urlDomain } = funnel;
      const entry = urlDomain ? checkoutEntryOffDomain(after, urlDomain.id) : null;
      if (urlDomain && entry && !checkoutEntryOffDomain(funnel.pages, urlDomain.id)) {
        throw new PageDashboardError(400, `Funnel "${funnel.funnelName}": ${checkoutEntryMessage(entry.name, urlDomain.host)}`);
      }
    }
  }

  private async uniqueCopySlug(source: string, domainIds: string[]): Promise<string> {
    const base = source.slice(0, PAGE_SLUG_MAX - 10);
    let candidate = `${base}-copy`;
    for (let n = 2; await this.slugConflictMessage(candidate, domainIds); n++) {
      candidate = `${base}-copy-${n}`;
    }
    return candidate;
  }
}
