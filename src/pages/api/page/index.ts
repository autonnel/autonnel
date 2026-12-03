import { requireFeature } from '@/modules/identity/published/principal';
import { defineRoute, ApiError } from '@/lib/api/define-route';
import { makeAuthoring } from '@/composition/make-authoring';
import { authoringDepsFromLocals } from '@/composition/authoring-runtime';
import { PageDashboardError, type PageDetailRow } from '@/modules/authoring/application/page-dashboard-service';
import type { PageDetailDto, PageAttachedDomainDto } from '@/contracts/pages';
import type { DomainRef } from '@/modules/authoring/domain/page-domains';
import { getTemplateData } from '@/lib/templates';

export const MAX_PAGE_DOMAIN_IDS = 50;

export function toDomainDtos(domains: DomainRef[]): PageAttachedDomainDto[] {
  return domains.map((d) => ({ id: d.id, host: d.host, isPrimary: d.isPrimary, isDefault: d.isDefault }));
}

export function assertDomainIds(domainIds: unknown): void {
  if (domainIds === undefined) return;
  if (!Array.isArray(domainIds) || domainIds.some((id) => typeof id !== 'string' || !id)) {
    throw new ApiError(400, 'domainIds must be an array of non-empty strings');
  }
  if (domainIds.length > MAX_PAGE_DOMAIN_IDS) {
    throw new ApiError(400, `domainIds accepts at most ${MAX_PAGE_DOMAIN_IDS} entries`);
  }
}

export function assertDefaultDomainId(value: unknown): void {
  if (value !== undefined && (typeof value !== 'string' || !value)) {
    throw new ApiError(400, 'defaultDomainId must be a non-empty string');
  }
}

export function toPageDetailDto(row: PageDetailRow): PageDetailDto {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    type: row.type,
    status: row.status,
    editorType: row.editorType,
    templateName: row.templateName,
    draftData: row.draftData,
    publishedData: row.publishedData,
    htmlContent: row.htmlContent,
    draftHtml: row.draftHtml,
    draftSettings: row.draftSettings,
    settings: row.settings,
    meta: row.meta,
    planContent: row.planContent,
    publishedAt: row.publishedAt ? row.publishedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    domains: toDomainDtos(row.domains),
    locked: !!row.lockedAt,
    lockedAt: row.lockedAt ? row.lockedAt.toISOString() : null,
  };
}

export const GET = defineRoute('GET /api/page', { feature: 'PAGES' }, async ({ query, locals }) => {
  const authoring = makeAuthoring(authoringDepsFromLocals(locals));
  const result = await authoring.pageDashboard.list({
    search: query.get('q') ?? undefined,
    type: query.get('type') ?? undefined,
    status: query.get('status') ?? undefined,
    domainId: query.get('domainId') ?? undefined,
    page: query.get('page') ? Number(query.get('page')) : undefined,
    perPage: query.get('perPage') ? Number(query.get('perPage')) : undefined,
  });
  return {
    pages: result.items.map((p) => ({
      id: p.id,
      name: p.name,
      slug: p.slug,
      type: p.type,
      status: p.status,
      editorType: p.editorType,
      createdAt: p.createdAt.toISOString(),
      updatedAt: p.updatedAt.toISOString(),
      domains: toDomainDtos(p.domains),
      locked: !!p.lockedAt,
      lockedAt: p.lockedAt ? p.lockedAt.toISOString() : null,
    })),
    bindings: result.bindings,
    total: result.total,
    page: result.page,
    perPage: result.perPage,
    totalPages: result.totalPages,
  };
});

export const POST = defineRoute('POST /api/page', { feature: 'PAGES', status: 201 }, async ({ input, locals }) => {
  requireFeature('PAGES_CREATE');
  if (!input) throw new ApiError(400, 'Invalid JSON body');
  assertDomainIds(input.domainIds);
  assertDefaultDomainId(input.defaultDomainId);
  if (input.templateName && input.templateId) throw new ApiError(400, 'Use either templateName or templateId');
  if (input.templateId && input.editorType === 'HTML') {
    throw new ApiError(400, 'Saved templates can only create component (Puck) pages');
  }
  const authoring = makeAuthoring(authoringDepsFromLocals(locals));
  try {
    const { templateId, ...rest } = input;
    if (templateId) {
      const { body } = await authoring.pageTemplates.get(templateId);
      const row = await authoring.pageDashboard.create({ ...rest, templateName: undefined, ...body });
      return toPageDetailDto(row);
    }
    const draftData =
      input.editorType !== 'HTML' && input.templateName ? getTemplateData(input.templateName) : undefined;
    const row = await authoring.pageDashboard.create({ ...rest, draftData });
    return toPageDetailDto(row);
  } catch (err) {
    if (err instanceof PageDashboardError) throw new ApiError(err.status, err.message);
    throw err;
  }
});
