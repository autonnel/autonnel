import { PAGE_NAME_MAX } from '@/contracts/pages';
import { recordAudit } from '@/lib/audit/record';
import { pageSnapshot } from '../domain/page-snapshot';
import { PageDashboardError, type PageDashboardRepositoryPort } from './page-dashboard-service';

export const PAGE_TEMPLATE_LIMIT = 200;
export const PAGE_TEMPLATE_BODY_MAX_BYTES = 2 * 1024 * 1024;
const KEY_PREFIX = 'custom:';

export interface PageTemplateBody {
  draftData: unknown;
  settings: unknown;
  meta: unknown;
  planContent: unknown;
}

export interface PageTemplateSummary {
  id: string;
  name: string;
  pageType: string;
  defaultSlug: string | null;
  createdAt: Date;
  createdBy: string | null;
}

export interface PageTemplate extends PageTemplateSummary {
  body: PageTemplateBody;
}

export interface NewPageTemplate {
  name: string;
  pageType: string;
  defaultSlug: string | null;
  sourcePageId: string;
  createdById: string | null;
  body: PageTemplateBody;
}

export interface PageTemplateRepositoryPort {
  count(): Promise<number>;
  create(t: NewPageTemplate): Promise<PageTemplateSummary>;
  list(): Promise<PageTemplateSummary[]>;
  find(id: string): Promise<PageTemplate | null>;
  delete(id: string): Promise<boolean>;
}

export function toTemplateKey(id: string): string {
  return `${KEY_PREFIX}${id}`;
}

export function parseTemplateKey(key: string): string | null {
  if (!key.startsWith(KEY_PREFIX)) return null;
  return key.slice(KEY_PREFIX.length) || null;
}

export class PageTemplateService {
  constructor(
    private readonly deps: {
      templates: PageTemplateRepositoryPort;
      pages: Pick<PageDashboardRepositoryPort, 'findDetail'>;
    },
  ) {}

  async saveFromPage(pageId: string, name: string | undefined, createdById: string | null): Promise<PageTemplateSummary> {
    const page = await this.deps.pages.findDetail(pageId);
    if (!page) throw new PageDashboardError(404, 'Page not found');
    if (page.editorType !== 'PUCK') {
      throw new PageDashboardError(400, 'Only component (Puck) pages can be saved as templates');
    }
    const finalName = name?.trim() || page.name;
    if (finalName.length > PAGE_NAME_MAX) {
      throw new PageDashboardError(400, `Name must be at most ${PAGE_NAME_MAX} characters`);
    }
    const snap = pageSnapshot(page);
    const body: PageTemplateBody = {
      draftData: snap.draftData,
      settings: snap.settings,
      meta: snap.meta,
      planContent: snap.planContent,
    };
    if (new TextEncoder().encode(JSON.stringify(body)).length > PAGE_TEMPLATE_BODY_MAX_BYTES) {
      throw new PageDashboardError(413, 'Page is too large to save as a template');
    }
    if ((await this.deps.templates.count()) >= PAGE_TEMPLATE_LIMIT) {
      throw new PageDashboardError(409, `Template limit reached (${PAGE_TEMPLATE_LIMIT})`);
    }
    const saved = await this.deps.templates.create({
      name: finalName,
      pageType: page.type,
      defaultSlug: page.slug || null,
      sourcePageId: page.id,
      createdById,
      body,
    });
    recordAudit({
      action: 'template.created',
      entityType: 'template',
      entityId: saved.id,
      entityLabel: saved.name,
      summary: `Saved page "${page.name}" as template "${saved.name}"`,
      changes: [{ field: 'sourcePageId', before: null, after: page.id }],
    });
    return saved;
  }

  list(): Promise<PageTemplateSummary[]> {
    return this.deps.templates.list();
  }

  async get(id: string): Promise<PageTemplate> {
    const t = await this.deps.templates.find(id);
    if (!t) throw new PageDashboardError(404, 'Template not found');
    return t;
  }

  async delete(id: string): Promise<void> {
    if (!(await this.deps.templates.delete(id))) throw new PageDashboardError(404, 'Template not found');
    recordAudit({ action: 'template.deleted', entityType: 'template', entityId: id, summary: 'Deleted a saved template' });
  }
}
