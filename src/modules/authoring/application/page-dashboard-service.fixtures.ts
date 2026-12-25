import {
  PageSlugConflictError,
  type PageDashboardRepositoryPort,
  type PageDomainPort,
  type PageDetailBase,
  type PageRowBase,
  type PageListQuery,
  type CreatePageInput,
  type UpdatePageInput,
  type PageFunnelBinding,
  type SlugConflict,
} from './page-dashboard-service';
import { chooseDefaultDomainId, type CoveragePage, type DomainRef } from '../domain/page-domains';

export function detail(over: Partial<PageDetailBase> = {}): PageDetailBase {
  const now = new Date();
  return {
    id: 'p1',
    name: 'Home',
    slug: 'home',
    type: 'CUSTOM',
    status: 'DRAFT',
    editorType: 'PUCK',
    createdAt: now,
    updatedAt: now,
    templateName: null,
    draftData: null,
    publishedData: null,
    htmlContent: null,
    draftHtml: null,
    draftSettings: null,
    settings: null,
    meta: null,
    planContent: null,
    publishedAt: null,
    ...over,
  };
}

interface Link {
  pageId: string;
  domainId: string;
  slug: string;
  createdAt: Date;
  isDefault: boolean;
}

const DOMAINS = [
  { id: 'd1', host: 'a.com', isPrimary: true },
  { id: 'd2', host: 'b.com', isPrimary: false },
  { id: 'd3', host: 'c.com', isPrimary: false },
];

export class FakeDomains implements PageDomainPort {
  links: Link[] = [];
  primary: string | null = 'd1';
  funnels: Array<{ funnelName: string; pageIds: string[]; urlDomain?: { id: string; host: string } }> = [];
  funnelUrls: Array<{ domainId: string; path: string; funnelName: string }> = [];
  pageTypes = new Map<string, string>();
  attachCalls: Array<{ domainId: string; pageIds: string[] }> = [];
  detachCalls: Array<{ domainId: string; pageIds: string[] }> = [];
  constructor(private readonly names: () => Map<string, string>) {}

  ref(link: Link): DomainRef {
    const d = DOMAINS.find((x) => x.id === link.domainId)!;
    return { id: d.id, host: d.host, isPrimary: d.isPrimary, isDefault: link.isDefault, attachedAt: link.createdAt };
  }
  syncDefaults(pageIds: string[], preferred?: string | null): void {
    for (const pageId of new Set(pageIds)) {
      const own = this.links.filter((l) => l.pageId === pageId);
      const current = preferred ?? own.find((l) => l.isDefault)?.domainId ?? null;
      const chosen = chooseDefaultDomainId({ currentDefaultId: current, attached: own.map((l) => this.ref(l)) });
      for (const l of own) l.isDefault = l.domainId === chosen;
    }
  }
  defaultOf(pageId: string): string | null {
    return this.links.find((l) => l.pageId === pageId && l.isDefault)?.domainId ?? null;
  }
  defaultCount(pageId: string): number {
    return this.links.filter((l) => l.pageId === pageId && l.isDefault).length;
  }
  write(pageId: string, slug: string, domainIds: string[], defaultDomainId?: string | null): void {
    for (const id of domainIds) {
      if (this.links.some((l) => l.domainId === id && l.slug === slug && l.pageId !== pageId)) {
        throw new PageSlugConflictError(slug);
      }
    }
    const kept = this.links.filter((l) => l.pageId !== pageId || domainIds.includes(l.domainId));
    for (const l of kept) if (l.pageId === pageId) l.slug = slug;
    for (const id of domainIds) {
      if (!kept.some((l) => l.pageId === pageId && l.domainId === id)) {
        kept.push({ pageId, domainId: id, slug, createdAt: new Date(), isDefault: false });
      }
    }
    this.links = kept;
    this.syncDefaults([pageId], defaultDomainId);
  }
  async listForPages(pageIds: string[]): Promise<Map<string, DomainRef[]>> {
    const map = new Map<string, DomainRef[]>();
    for (const id of pageIds) map.set(id, this.links.filter((l) => l.pageId === id).map((l) => this.ref(l)));
    return map;
  }
  noDomains = false;
  async listDomains() {
    if (this.noDomains) return [];
    return DOMAINS.map((d) => ({ ...d, pageCount: this.links.filter((l) => l.domainId === d.id).length }));
  }
  async defaultDomainId() {
    return this.primary;
  }
  async findSlugConflicts(slug: string, domainIds: string[], exceptPageId?: string): Promise<SlugConflict[]> {
    const pages = this.links
      .filter((l) => l.slug === slug && domainIds.includes(l.domainId) && l.pageId !== exceptPageId)
      .map((l) => ({ host: this.ref(l).host, pageName: this.names().get(l.pageId) ?? '' }));
    const funnels = this.funnelUrls
      .filter((u) => u.path === slug && domainIds.includes(u.domainId))
      .map((u) => ({ host: DOMAINS.find((d) => d.id === u.domainId)!.host, funnelName: u.funnelName }));
    return [...pages, ...funnels];
  }
  realAttach = false;
  async attach(domainId: string, pageIds: string[]) {
    this.attachCalls.push({ domainId, pageIds });
    if (this.realAttach) {
      const attached: string[] = [];
      const conflicts: Array<{ pageId: string; slug: string; pageName: string }> = [];
      for (const pageId of pageIds) {
        const slug = this.links.find((l) => l.pageId === pageId)?.slug ?? pageId;
        const holder = this.links.find((l) => l.domainId === domainId && l.slug === slug && l.pageId !== pageId);
        if (holder) {
          conflicts.push({ pageId, slug, pageName: this.names().get(holder.pageId) ?? '' });
          continue;
        }
        if (!this.links.some((l) => l.pageId === pageId && l.domainId === domainId)) {
          this.links.push({ pageId, domainId, slug, createdAt: new Date(), isDefault: false });
        }
        attached.push(pageId);
      }
      this.syncDefaults(attached);
      return { attached, conflicts };
    }
    return { attached: pageIds.slice(1), conflicts: [{ pageId: pageIds[0], slug: 'x', pageName: 'Other' }] };
  }
  async detach(domainId: string, pageIds: string[]) {
    this.detachCalls.push({ domainId, pageIds });
    this.links = this.links.filter((l) => !(l.domainId === domainId && pageIds.includes(l.pageId)));
    this.syncDefaults(pageIds);
  }
  async funnelCoveragePages(pageId: string) {
    const map = await this.listForPages([...new Set(this.funnels.flatMap((f) => f.pageIds))]);
    return this.funnels
      .filter((f) => f.pageIds.includes(pageId))
      .map((f) => ({
        funnelName: f.funnelName,
        urlDomain: f.urlDomain ?? null,
        pages: f.pageIds.map(
          (id): CoveragePage => ({ id, name: this.names().get(id) ?? id, type: this.pageTypes.get(id) ?? 'CUSTOM', domains: map.get(id) ?? [] }),
        ),
      }));
  }
}

export class FakeRepo implements PageDashboardRepositoryPort {
  rows = new Map<string, PageDetailBase>();
  bindings: PageFunnelBinding[] = [];
  invalidated: Array<{ pageId: string; slug: string; hosts: string[] }> = [];
  tenantInvalidations = 0;
  updateCalls = 0;
  lastCreateDomainIds: string[] | undefined;
  lastCreateInput: CreatePageInput | undefined;
  lastDefaultDomainId: string | null | undefined;
  domains!: FakeDomains;

  async list(query: PageListQuery): Promise<{ items: PageRowBase[]; total: number }> {
    let items = [...this.rows.values()];
    if (query.search) items = items.filter((r) => r.name.includes(query.search!) || r.slug.includes(query.search!));
    return { items, total: items.length };
  }
  async funnelBindings(): Promise<PageFunnelBinding[]> {
    return this.bindings;
  }
  async findDetail(id: string): Promise<PageDetailBase | null> {
    return this.rows.get(id) ?? null;
  }
  async create(input: CreatePageInput & { domainIds: string[] }): Promise<PageDetailBase> {
    this.lastCreateDomainIds = input.domainIds;
    this.lastCreateInput = input;
    this.lastDefaultDomainId = input.defaultDomainId;
    const row = detail({ id: `new-${input.slug}`, name: input.name, slug: input.slug, type: input.type, editorType: input.editorType });
    this.domains.write(row.id, row.slug, input.domainIds, input.defaultDomainId);
    this.rows.set(row.id, row);
    return row;
  }
  async update(pageId: string, input: UpdatePageInput): Promise<PageDetailBase> {
    this.updateCalls++;
    const existing = this.rows.get(pageId);
    if (!existing) throw new Error('not found');
    const set = <K extends keyof UpdatePageInput>(key: K) => (input[key] !== undefined ? { [key]: input[key] } : {});
    const merged = detail({
      ...existing,
      ...set('name'),
      ...set('slug'),
      ...set('status'),
      ...set('draftData'),
      ...set('publishedData'),
      ...set('draftHtml'),
      ...set('htmlContent'),
      ...set('draftSettings'),
      ...set('settings'),
      ...set('meta'),
      ...set('planContent'),
    } as Partial<PageDetailBase>);
    if (input.status === 'PUBLISHED' && input.publishedData === undefined) merged.publishedData = merged.draftData;
    if (input.htmlContent !== undefined && input.draftHtml === undefined) merged.draftHtml = input.htmlContent;
    if (input.publishedData !== undefined && input.draftData === undefined) merged.draftData = input.publishedData;
    if (input.settings !== undefined && input.draftSettings === undefined) merged.draftSettings = input.settings;
    const current = this.domains.links.filter((l) => l.pageId === pageId).map((l) => l.domainId);
    this.lastDefaultDomainId = input.defaultDomainId;
    this.domains.write(pageId, merged.slug, input.domainIds ?? current, input.defaultDomainId);
    this.rows.set(pageId, merged);
    return merged;
  }
  async copyToNew(source: PageDetailBase, name: string, slug: string, domainIds: string[], defaultDomainId: string | null): Promise<PageDetailBase> {
    const row = detail({ id: `copy-${slug}`, name, slug, type: source.type, editorType: source.editorType });
    this.lastDefaultDomainId = defaultDomainId;
    this.domains.write(row.id, slug, domainIds, defaultDomainId);
    this.rows.set(row.id, row);
    return row;
  }
  async copyOnto(source: PageDetailBase, targetPageId: string): Promise<PageDetailBase | null> {
    const t = this.rows.get(targetPageId);
    if (!t) return null;
    const merged = detail({ ...t, editorType: source.editorType });
    this.rows.set(targetPageId, merged);
    return merged;
  }
  async delete(id: string): Promise<boolean> {
    return this.rows.delete(id);
  }
  async invalidateCache(pageId: string, slug: string, hosts: string[]): Promise<void> {
    this.invalidated.push({ pageId, slug, hosts: [...hosts].sort() });
  }
  async invalidateTenantCaches(): Promise<void> {
    this.tenantInvalidations++;
  }
}
