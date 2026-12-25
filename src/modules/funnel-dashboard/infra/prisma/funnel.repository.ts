// tenantId is auto-injected by the Prisma extension on every write/where.
import { FUNNEL_URL_SELECT, funnelUrlOf, type FunnelUrlTarget, type FunnelUrlRow } from '@/lib/funnels/funnel-url';
import { withFollowedDomains } from '@/lib/funnels/followed-url';
import { FunnelUrlError } from '@/lib/funnels/funnel-url-path';
import type { FunnelRecord, FunnelRepository, FunnelWrite } from '../../application/ports';
import { assertPagesUnlocked } from '@/lib/pages/page-lock';

type Client = ReturnType<typeof import('../../../platform/infra/prisma-tenant-extension').getTenantPrisma>;

interface FunnelRow extends FunnelUrlRow {
  id: string;
  name: string;
  description: string | null;
  steps: unknown;
  transitions: unknown;
  createdAt: Date;
  updatedAt: Date;
}

interface FunnelStep {
  stepSlug: string;
  pageId: string;
}

interface PageCloneRow {
  id: string;
  name: string;
  slug: string;
  type: string;
  editorType: string;
  templateName: string | null;
  draftData: unknown;
  publishedData: unknown;
  draftDocument: unknown;
  htmlContent: string | null;
  draftHtml: string | null;
  settings: unknown;
  draftSettings: unknown;
  seo: unknown;
  meta: unknown;
}

function toRecord(row: FunnelRow): FunnelRecord {
  return { id: row.id, name: row.name, description: row.description, url: funnelUrlOf(row), createdAt: row.createdAt, updatedAt: row.updatedAt };
}

const WITH_URL = { urlDomain: FUNNEL_URL_SELECT.urlDomain } as const;

const urlColumns = (url: FunnelUrlTarget | null | undefined) =>
  url === undefined ? {} : { urlDomainId: url?.domainId ?? null, urlPath: url?.path ?? null };

// The unique index decides a race between two funnels saving the same address.
async function asUrlConflict<T>(url: FunnelUrlTarget | null | undefined, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (url && (err as { code?: string } | null)?.code === 'P2002') {
      throw new FunnelUrlError(409, `/${url.path} is already the URL of another funnel on that domain`);
    }
    throw err;
  }
}

export class PrismaFunnelDashboardRepository implements FunnelRepository {
  constructor(private readonly db: Client) {}

  private async record(row: unknown): Promise<FunnelRecord> {
    return toRecord((await withFollowedDomains(this.db, [row as FunnelRow]))[0]);
  }

  async list(): Promise<FunnelRecord[]> {
    const rows = await this.db.funnel.findMany({ orderBy: { updatedAt: 'desc' }, include: WITH_URL });
    return (await withFollowedDomains(this.db, rows as unknown as FunnelRow[])).map(toRecord);
  }

  async findById(id: string): Promise<FunnelRecord | null> {
    const row = await this.db.funnel.findFirst({ where: { id }, include: WITH_URL });
    return row ? this.record(row) : null;
  }

  async create(input: { name: string; description: string | null; url?: FunnelUrlTarget | null }): Promise<FunnelRecord> {
    const row = await asUrlConflict(input.url, () =>
      this.db.funnel.create({
        data: { name: input.name, description: input.description, ...urlColumns(input.url) } as never,
        include: WITH_URL,
      }),
    );
    return this.record(row);
  }

  async update(id: string, patch: FunnelWrite): Promise<FunnelRecord | null> {
    const { url, ...fields } = patch;
    const result = await asUrlConflict(url, () =>
      this.db.funnel.updateMany({ where: { id }, data: { ...fields, ...urlColumns(url) } as never }),
    );
    if (result.count === 0) return null;
    const row = await this.db.funnel.findFirst({ where: { id }, include: WITH_URL });
    return row ? this.record(row) : null;
  }

  async delete(id: string): Promise<boolean> {
    const row = (await this.db.funnel.findFirst({ where: { id } })) as { steps?: unknown } | null;
    const steps = (row?.steps as Array<{ pageId?: string }> | null) ?? [];
    await assertPagesUnlocked(this.db as never, steps.map((s) => s?.pageId ?? ''));
    const result = await this.db.funnel.deleteMany({ where: { id } });
    return result.count > 0;
  }

  async duplicate(id: string, name: string, opts?: { clonePages?: boolean }): Promise<FunnelRecord | null> {
    const source = (await this.db.funnel.findFirst({ where: { id } })) as unknown as FunnelRow | null;
    if (!source) return null;
    const steps = opts?.clonePages ? await this.cloneStepPages(source.steps) : source.steps;
    const row = await this.db.funnel.create({
      data: {
        name,
        description: source.description,
        steps,
        transitions: source.transitions,
      } as never,
    });
    return this.record(row);
  }

  // For "duplicate as variant arm": give the copy its own pages so editing the variant never
  // mutates the control's pages. Without this the arm shares the control's pageIds and the
  // experiment is a no-op. A shared page is cloned once even if several steps reference it.
  private async cloneStepPages(rawSteps: unknown): Promise<FunnelStep[]> {
    const steps = Array.isArray(rawSteps) ? (rawSteps as FunnelStep[]) : [];
    const clonedPageIds = new Map<string, string>();
    const result: FunnelStep[] = [];
    for (const step of steps) {
      if (!step?.pageId) {
        result.push(step);
        continue;
      }
      let newPageId = clonedPageIds.get(step.pageId);
      if (!newPageId) {
        newPageId = (await this.clonePage(step.pageId)) ?? step.pageId;
        clonedPageIds.set(step.pageId, newPageId);
      }
      result.push({ ...step, pageId: newPageId });
    }
    return result;
  }

  private async clonePage(pageId: string): Promise<string | null> {
    const source = (await this.db.page.findFirst({ where: { id: pageId } })) as unknown as PageCloneRow | null;
    if (!source) return null;
    const slug = await this.uniqueSlug(source.slug);
    const created = (await this.db.page.create({
      data: {
        name: source.name ? `${source.name} (Copy)` : source.name,
        slug,
        type: source.type,
        editorType: source.editorType,
        templateName: source.templateName,
        status: 'DRAFT',
        publishState: 'draft',
        draftData: (source.publishedData ?? source.draftData ?? undefined) as never,
        draftDocument: (source.draftDocument ?? undefined) as never,
        htmlContent: source.htmlContent,
        draftHtml: source.draftHtml ?? source.htmlContent,
        settings: (source.settings ?? undefined) as never,
        draftSettings: (source.draftSettings ?? source.settings ?? undefined) as never,
        seo: (source.seo ?? undefined) as never,
        meta: (source.meta ?? undefined) as never,
      } as never,
    })) as { id: string };
    await this.copyPageDomains(pageId, created.id, slug);
    return created.id;
  }

  // Keeps the source default; a source without one gets the default rule (primary, else earliest).
  private async copyPageDomains(fromPageId: string, toPageId: string, slug: string): Promise<void> {
    const rows = (await this.db.pageDomain.findMany({
      where: { pageId: fromPageId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { domainId: true, isDefault: true, domain: { select: { isPrimary: true } } },
    })) as Array<{ domainId: string; isDefault: boolean; domain: { isPrimary: boolean } }>;
    if (rows.length === 0) return;
    const chosen = (rows.find((r) => r.isDefault) ?? rows.find((r) => r.domain.isPrimary) ?? rows[0]).domainId;
    await this.db.pageDomain.createMany({
      data: rows.map((r) => ({ pageId: toPageId, domainId: r.domainId, slug, isDefault: r.domainId === chosen })) as never,
      skipDuplicates: true,
    });
  }

  private async uniqueSlug(base: string): Promise<string> {
    let candidate = `${base}-copy`;
    let n = 2;
    while (
      (await this.db.page.findFirst({ where: { slug: candidate }, select: { id: true } })) ??
      (await this.db.funnel.findFirst({ where: { urlPath: candidate }, select: { id: true } }))
    ) {
      candidate = `${base}-copy-${n++}`;
    }
    return candidate;
  }
}
