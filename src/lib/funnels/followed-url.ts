import { entryPageIdOf, type OrderableStep } from '@/lib/funnel-step-order';
import type { FunnelUrlRow } from './funnel-url';

interface PageDb {
  page: { findMany(args: unknown): Promise<unknown> };
}

interface PageRow {
  id: string;
  type: string;
  domains: Array<{ isDefault: boolean; domain: { id: string; host: string; isPrimary: boolean } }>;
}

// A funnel URL saved without a domain follows its first page: fills in that page's preferred domain.
// Rows with a domain of their own, or without a path, come back untouched and cost no query.
export async function withFollowedDomains<T extends { steps?: unknown } & FunnelUrlRow>(db: unknown, rows: T[]): Promise<T[]> {
  const stepsOf = (row: T) => (Array.isArray(row.steps) ? (row.steps as OrderableStep[]).filter(Boolean) : []);
  const following = rows.filter((r) => r.urlPath && !r.urlDomain);
  const pageIds = [...new Set(following.flatMap((r) => stepsOf(r).map((s) => s.pageId)))].filter((id): id is string => !!id);
  if (pageIds.length === 0) return rows;
  const pages = (await (db as PageDb).page.findMany({
    where: { id: { in: pageIds } },
    select: {
      id: true,
      type: true,
      domains: {
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { isDefault: true, domain: { select: { id: true, host: true, isPrimary: true } } },
      },
    },
  })) as PageRow[];
  const byId = new Map(pages.map((p) => [p.id, p]));
  const typeById = new Map(pages.map((p) => [p.id, p.type]));
  return rows.map((row) => {
    if (!row.urlPath || row.urlDomain) return row;
    const domains = byId.get(entryPageIdOf(stepsOf(row), typeById) ?? '')?.domains ?? [];
    const chosen = domains.find((d) => d.isDefault) ?? domains.find((d) => d.domain.isPrimary) ?? domains[0];
    return chosen ? { ...row, urlDomain: chosen.domain, urlFollowsPage: true } : row;
  });
}
