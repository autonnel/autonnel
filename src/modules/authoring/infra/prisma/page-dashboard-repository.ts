import type { PrismaClient, Prisma } from '@prisma/client';
import { dbAll } from '@/lib/db';
import { pageSnapshot } from '../../domain/page-snapshot';
import { assertPagesUnlocked, PageLockedError } from '@/lib/pages/page-lock';
import {
  asSlugConflict,
  createPageDomainRows,
  syncPageDefaults,
  syncPageDomainSlug,
  writePageDomainRows,
} from './page-domain-repository';
import type {
  PageDashboardRepositoryPort,
  PageRowBase,
  PageDetailBase,
  PageFunnelBinding,
  PageListQuery,
  CreatePageInput,
  UpdatePageInput,
} from '../../application/page-dashboard-service';

const PAGE_TYPE_DB: Record<string, string> = {
  checkout: 'CHECKOUT',
  thankyou: 'THANKYOU',
  upsell: 'UPSELL',
  error: 'ERROR',
  custom: 'CUSTOM',
};

interface DetailSelectRow {
  id: string;
  name: string;
  slug: string;
  type: string;
  status: string;
  editorType: string;
  createdAt: Date;
  updatedAt: Date;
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
  lockedAt: Date | null;
}

function toDetail(row: DetailSelectRow): PageDetailBase {
  return { ...row };
}

function preferredDefault(pageId: string, domainId: string | null): Map<string, string> {
  return domainId ? new Map([[pageId, domainId]]) : new Map();
}

export class PrismaPageDashboardRepository implements PageDashboardRepositoryPort {
  constructor(
    private readonly db: PrismaClient,
    private readonly tenantId: string,
    private readonly invalidate: (tenantId: string, pageId: string, slug: string, hosts: string[]) => Promise<void>,
    private readonly invalidateTenant: (tenantId: string) => Promise<void>,
  ) {}

  async list(query: PageListQuery): Promise<{ items: PageRowBase[]; total: number }> {
    const where: Prisma.PageWhereInput = {};
    if (query.domainId === 'none') where.domains = { none: {} };
    else if (query.domainId) where.domains = { some: { domainId: query.domainId } };
    if (query.funnelId) {
      const stepPageIds = await this.funnelStepPageIds(query.funnelId === 'none' ? undefined : query.funnelId);
      where.id = query.funnelId === 'none' ? { notIn: stepPageIds } : { in: stepPageIds };
    }
    if (query.type) where.type = query.type.toUpperCase();
    if (query.status) where.status = query.status.toUpperCase();
    const search = query.search?.trim();
    if (search) {
      where.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { slug: { contains: search, mode: 'insensitive' } },
      ];
    }
    const page = query.page ?? 1;
    const perPage = query.perPage ?? 20;
    const [rows, total] = await dbAll([
      () =>
        this.db.page.findMany({
          where,
          orderBy: { updatedAt: 'desc' },
          skip: (page - 1) * perPage,
          take: perPage,
          select: {
            id: true,
            name: true,
            slug: true,
            type: true,
            status: true,
            editorType: true,
            createdAt: true,
            updatedAt: true,
            lockedAt: true,
          },
        }),
      () => this.db.page.count({ where }),
    ]);
    return { items: rows as PageRowBase[], total };
  }

  private async funnelStepPageIds(funnelId?: string): Promise<string[]> {
    const funnels = await this.db.funnel.findMany({ where: funnelId ? { id: funnelId } : {}, select: { steps: true } });
    const ids = new Set<string>();
    for (const f of funnels) {
      const steps = Array.isArray(f.steps) ? (f.steps as Array<{ pageId?: string }>) : [];
      for (const s of steps) if (s?.pageId) ids.add(s.pageId);
    }
    return [...ids];
  }

  async funnelBindings(pageIds: string[]): Promise<PageFunnelBinding[]> {
    if (pageIds.length === 0) return [];
    const funnels = await this.db.funnel.findMany({ select: { id: true, name: true, steps: true } });
    const wanted = new Set(pageIds);
    const bindings: PageFunnelBinding[] = [];
    for (const f of funnels) {
      const steps = Array.isArray(f.steps) ? (f.steps as Array<{ pageId?: string }>) : [];
      const seen = new Set<string>();
      for (const s of steps) {
        if (s?.pageId && wanted.has(s.pageId) && !seen.has(s.pageId)) {
          seen.add(s.pageId);
          bindings.push({ pageId: s.pageId, funnelId: f.id, funnelName: f.name });
        }
      }
    }
    return bindings;
  }

  async findDetail(pageId: string): Promise<PageDetailBase | null> {
    const row = (await this.db.page.findFirst({ where: { id: pageId } })) as DetailSelectRow | null;
    return row ? toDetail(row) : null;
  }

  async create(input: CreatePageInput): Promise<PageDetailBase> {
    const status = input.status ?? 'DRAFT';
    const data: Record<string, unknown> = {
      name: input.name,
      slug: input.slug,
      type: PAGE_TYPE_DB[input.type] ?? input.type.toUpperCase(),
      editorType: input.editorType ?? 'PUCK',
      status,
    };
    if (input.templateName !== undefined) data.templateName = input.templateName;
    if (input.draftData !== undefined) data.draftData = input.draftData;
    if (input.publishedData !== undefined) data.publishedData = input.publishedData;
    if (input.meta !== undefined) data.meta = input.meta;
    if (input.settings !== undefined) {
      data.draftSettings = input.settings;
      data.settings = input.settings;
    }
    if (input.planContent !== undefined) data.planContent = input.planContent;
    if (status === 'PUBLISHED') {
      data.publishState = 'published';
      data.publishedAt = new Date();
    }
    return this.createWithDomains(data, input.slug, input.domainIds ?? [], input.defaultDomainId ?? null);
  }

  private async createWithDomains(
    data: Record<string, unknown>,
    slug: string,
    domainIds: string[],
    defaultDomainId: string | null,
  ): Promise<PageDetailBase> {
    if (domainIds.length === 0) {
      return toDetail((await this.db.page.create({ data: data as never })) as unknown as DetailSelectRow);
    }
    const row = await asSlugConflict(slug, () =>
      this.db.$transaction(async (tx) => {
        const created = await tx.page.create({ data: data as never });
        await createPageDomainRows(tx, this.tenantId, created.id, slug, domainIds);
        await syncPageDefaults(tx, [created.id], preferredDefault(created.id, defaultDomainId));
        return created;
      }),
    );
    return toDetail(row as unknown as DetailSelectRow);
  }

  async update(pageId: string, input: UpdatePageInput): Promise<PageDetailBase> {
    const current = await this.db.page.findFirst({ where: { id: pageId } });
    if (!current) throw new Error('Page not found');
    const row = current as unknown as DetailSelectRow;
    if (row.lockedAt) throw new PageLockedError([pageId]);
    const data: Prisma.PageUncheckedUpdateInput = {};
    if (input.name !== undefined) data.name = input.name;
    if (input.slug !== undefined) data.slug = input.slug;
    if (input.meta !== undefined) data.meta = input.meta as Prisma.InputJsonValue;
    if (input.planContent !== undefined) data.planContent = input.planContent as Prisma.InputJsonValue;

    // Every content column is a draft/live pair (draftData/publishedData, draftHtml/htmlContent,
    // draftSettings/settings). Writing one half without the other lets the next publish promote the
    // stale half over content that already landed, which reads as "the API returned 200 but the page
    // never changed", so a write to either half carries its twin unless the caller set both.
    if (input.draftData !== undefined) data.draftData = input.draftData as Prisma.InputJsonValue;
    if (input.publishedData !== undefined) {
      data.publishedData = input.publishedData as Prisma.InputJsonValue;
      if (input.draftData === undefined) data.draftData = input.publishedData as Prisma.InputJsonValue;
    }
    if (input.htmlContent !== undefined) {
      data.htmlContent = input.htmlContent;
      if (input.draftHtml === undefined) data.draftHtml = input.htmlContent;
    }
    if (input.draftHtml !== undefined) data.draftHtml = input.draftHtml;
    if (input.settings !== undefined) {
      data.settings = input.settings as Prisma.InputJsonValue;
      if (input.draftSettings === undefined) data.draftSettings = input.settings as Prisma.InputJsonValue;
    }
    if (input.draftSettings !== undefined) data.draftSettings = input.draftSettings as Prisma.InputJsonValue;

    if (input.status !== undefined) {
      data.status = input.status;
      if (input.status === 'PUBLISHED') {
        data.publishedAt = new Date();
        // Publishing promotes whatever this same request is writing first: content and
        // publish:true arriving together is the common single-call API/MCP shape, and reading
        // only the stored draft there would publish the previous revision.
        if (input.publishedData === undefined) {
          const promoted = input.draftData ?? row.draftData ?? undefined;
          if (promoted !== null && promoted !== undefined) {
            data.publishedData = promoted as Prisma.InputJsonValue;
          }
        }
        // GRAPESJS is HTML-backed too, so it promotes through the same pair.
        if (row.editorType !== 'PUCK') {
          const html = input.draftHtml ?? input.htmlContent ?? row.draftHtml ?? row.htmlContent ?? undefined;
          const settings = (input.draftSettings ??
            input.settings ??
            row.draftSettings ??
            row.settings ??
            undefined) as Prisma.InputJsonValue | undefined;
          if (html !== undefined && html !== null) {
            data.htmlContent = html;
            data.draftHtml = html;
          }
          if (settings !== undefined && settings !== null) {
            data.settings = settings;
            data.draftSettings = settings;
          }
        }
      }
    }

    const slug = input.slug ?? row.slug;
    const slugChanged = slug !== row.slug;
    if (input.domainIds === undefined && input.defaultDomainId === undefined && !slugChanged) {
      await this.db.page.update({ where: { id: pageId }, data });
    } else {
      await asSlugConflict(slug, () =>
        this.db.$transaction(async (tx) => {
          await tx.page.update({ where: { id: pageId }, data });
          if (input.domainIds !== undefined) await writePageDomainRows(tx, this.tenantId, pageId, slug, input.domainIds);
          else await syncPageDomainSlug(tx, pageId, slug);
          await syncPageDefaults(tx, [pageId], preferredDefault(pageId, input.defaultDomainId ?? null));
        }),
      );
    }
    const updated = await this.findDetail(pageId);
    if (!updated) throw new Error('Page not found after update');
    return updated;
  }

  private copyData(source: PageDetailBase): Prisma.PageUncheckedUpdateInput {
    const snap = pageSnapshot(source);
    const settings = (snap.settings ?? undefined) as Prisma.InputJsonValue | undefined;
    return {
      draftData: (snap.draftData ?? undefined) as Prisma.InputJsonValue | undefined,
      htmlContent: snap.html,
      draftHtml: snap.html,
      draftSettings: settings,
      settings,
      meta: snap.meta as Prisma.InputJsonValue,
      planContent: (snap.planContent ?? undefined) as Prisma.InputJsonValue | undefined,
    };
  }

  async copyToNew(
    source: PageDetailBase,
    name: string,
    slug: string,
    domainIds: string[],
    defaultDomainId: string | null,
  ): Promise<PageDetailBase> {
    const data = {
      name,
      slug,
      type: source.type,
      templateName: source.templateName,
      editorType: source.editorType,
      status: 'DRAFT',
      ...this.copyData(source),
    };
    return this.createWithDomains(data, slug, domainIds, defaultDomainId);
  }

  async copyOnto(source: PageDetailBase, targetPageId: string): Promise<PageDetailBase | null> {
    const target = await this.db.page.findFirst({ where: { id: targetPageId } });
    if (!target) return null;
    if ((target as { lockedAt?: Date | null }).lockedAt) throw new PageLockedError([targetPageId]);
    await this.db.page.update({
      where: { id: targetPageId },
      data: {
        ...this.copyData(source),
        editorType: source.editorType,
        templateName: source.templateName,
        status: 'DRAFT',
      },
    });
    return this.findDetail(targetPageId);
  }

  async delete(pageId: string): Promise<boolean> {
    await assertPagesUnlocked(this.db as never, [pageId]);
    const result = await this.db.page.deleteMany({ where: { id: pageId } });
    return result.count > 0;
  }

  async invalidateCache(pageId: string, slug: string, hosts: string[]): Promise<void> {
    await this.invalidate(this.tenantId, pageId, slug, hosts);
  }

  async invalidateTenantCaches(): Promise<void> {
    await this.invalidateTenant(this.tenantId);
  }
}
