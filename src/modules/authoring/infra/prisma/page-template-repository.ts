import type { PrismaClient, Prisma } from '@prisma/client';
import type {
  NewPageTemplate,
  PageTemplate,
  PageTemplateBody,
  PageTemplateRepositoryPort,
  PageTemplateSummary,
} from '../../application/page-template-service';

const SCOPE = 'page';

interface TemplateRow {
  id: string;
  name: string;
  pageType: string;
  defaultSlug: string | null;
  createdById: string | null;
  createdAt: Date;
  body: unknown;
}

function toSummary(row: TemplateRow, createdBy: string | null): PageTemplateSummary {
  return {
    id: row.id,
    name: row.name,
    pageType: row.pageType,
    defaultSlug: row.defaultSlug,
    createdAt: row.createdAt,
    createdBy,
  };
}

export class PrismaPageTemplateRepository implements PageTemplateRepositoryPort {
  constructor(private readonly db: PrismaClient) {}

  count(): Promise<number> {
    return this.db.template.count({ where: { scope: SCOPE } });
  }

  async create(t: NewPageTemplate): Promise<PageTemplateSummary> {
    const row = await this.db.template.create({
      data: {
        scope: SCOPE,
        name: t.name,
        pageType: t.pageType,
        defaultSlug: t.defaultSlug,
        sourcePageId: t.sourcePageId,
        createdById: t.createdById,
        body: t.body as unknown as Prisma.InputJsonValue,
      } as never,
    });
    return toSummary(row as TemplateRow, (await this.userLabels([t.createdById])).get(t.createdById ?? '') ?? null);
  }

  async list(): Promise<PageTemplateSummary[]> {
    const rows = (await this.db.template.findMany({
      where: { scope: SCOPE },
      orderBy: { createdAt: 'desc' },
    })) as TemplateRow[];
    const labels = await this.userLabels(rows.map((r) => r.createdById));
    return rows.map((r) => toSummary(r, r.createdById ? labels.get(r.createdById) ?? null : null));
  }

  async find(id: string): Promise<PageTemplate | null> {
    const row = (await this.db.template.findFirst({ where: { id, scope: SCOPE } })) as TemplateRow | null;
    if (!row) return null;
    const labels = await this.userLabels([row.createdById]);
    return {
      ...toSummary(row, row.createdById ? labels.get(row.createdById) ?? null : null),
      body: row.body as PageTemplateBody,
    };
  }

  async delete(id: string): Promise<boolean> {
    const res = await this.db.template.deleteMany({ where: { id, scope: SCOPE } });
    return res.count > 0;
  }

  private async userLabels(ids: Array<string | null>): Promise<Map<string, string>> {
    const wanted = [...new Set(ids.filter((id): id is string => !!id))];
    if (wanted.length === 0) return new Map();
    const users = await this.db.user.findMany({
      where: { id: { in: wanted } },
      select: { id: true, name: true, email: true },
    });
    return new Map(users.map((u) => [u.id, u.name || u.email]));
  }
}
