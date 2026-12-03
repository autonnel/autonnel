import type { PageRef } from '../../domain/services/url-attribution';

interface PageClient {
  page: {
    findMany(args: unknown): Promise<unknown>;
  };
}

interface PageRow {
  id: string;
  slug: string;
  domains: Array<{ domain: { host: string } }>;
}

export async function loadAttributionPages(db: PageClient, where: Record<string, unknown> = {}): Promise<PageRef[]> {
  const rows = (await db.page.findMany({
    where,
    select: { id: true, slug: true, domains: { select: { domain: { select: { host: true } } } } },
  })) as PageRow[];
  return rows.map((r) => ({ id: r.id, slug: r.slug, hosts: r.domains.map((d) => d.domain.host) }));
}
