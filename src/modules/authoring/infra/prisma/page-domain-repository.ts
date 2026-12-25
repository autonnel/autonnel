import type { PrismaClient, Prisma } from '@prisma/client';
import { chooseDefaultDomainId, type CoveragePage, type DomainRef } from '../../domain/page-domains';
import { PageSlugConflictError, type AttachResult, type FunnelCoverage, type PageDomainPort, type SlugConflict } from '../../application/page-dashboard-service';
import { assertPagesUnlocked, PageLockedError } from '@/lib/pages/page-lock';
import { FUNNEL_URL_SELECT, type FunnelUrlRow } from '@/lib/funnels/funnel-url';

type PageDomainClient = Pick<Prisma.TransactionClient, 'pageDomain'>;

const DOMAIN_ORDER = [{ createdAt: 'asc' as const }, { id: 'asc' as const }];
const REPAIR_BATCH = 200;
// Bulk default writes go through Hyperdrive to a remote DB; the 5s default is too tight.
const BULK_TX = { timeout: 15000 };

export function isUniqueViolation(err: unknown): boolean {
  return (err as { code?: string } | null)?.code === 'P2002';
}

export async function asSlugConflict<T>(slug: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (isUniqueViolation(err)) throw new PageSlugConflictError(slug);
    throw err;
  }
}

export async function createPageDomainRows(
  client: PageDomainClient,
  tenantId: string,
  pageId: string,
  slug: string,
  domainIds: string[],
): Promise<void> {
  const ids = [...new Set(domainIds)];
  if (ids.length === 0) return;
  // Rows from one call would share now(); 1ms steps keep "earliest attached" in the order given.
  const base = Date.now();
  await client.pageDomain.createMany({
    data: ids.map((domainId, i) => ({ tenantId, pageId, domainId, slug, createdAt: new Date(base + i) })),
  });
}

// Kept rows keep their createdAt, so the "earliest attached" host does not move on edit.
export async function writePageDomainRows(
  client: PageDomainClient,
  tenantId: string,
  pageId: string,
  slug: string,
  domainIds: string[],
): Promise<void> {
  const ids = [...new Set(domainIds)];
  await client.pageDomain.deleteMany({ where: { pageId, domainId: { notIn: ids } } });
  await client.pageDomain.updateMany({ where: { pageId }, data: { slug } });
  const existing = await client.pageDomain.findMany({ where: { pageId }, select: { domainId: true } });
  const have = new Set(existing.map((e) => e.domainId));
  await createPageDomainRows(client, tenantId, pageId, slug, ids.filter((id) => !have.has(id)));
}

export async function syncPageDomainSlug(client: PageDomainClient, pageId: string, slug: string): Promise<void> {
  await client.pageDomain.updateMany({ where: { pageId }, data: { slug } });
}

interface DefaultRow {
  pageId: string;
  domainId: string;
  isDefault: boolean;
  createdAt: Date;
  domain: { isPrimary: boolean };
}

// Leaves exactly one isDefault row per page that has domains: the preferred id if attached, else
// the current default, else the default rule. Run it inside the transaction that wrote the rows.
// Issues one read and at most two writes regardless of page count. Returns how many pages changed.
export async function syncPageDefaults(
  client: PageDomainClient,
  pageIds: string[],
  preferred: ReadonlyMap<string, string> = new Map(),
): Promise<number> {
  const ids = [...new Set(pageIds)];
  if (ids.length === 0) return 0;
  const rows = (await client.pageDomain.findMany({
    where: { pageId: { in: ids } },
    orderBy: DOMAIN_ORDER,
    select: { pageId: true, domainId: true, isDefault: true, createdAt: true, domain: { select: { isPrimary: true } } },
  })) as DefaultRow[];
  const byPage = new Map<string, DefaultRow[]>();
  for (const r of rows) byPage.set(r.pageId, [...(byPage.get(r.pageId) ?? []), r]);
  const pairs: Array<{ pageId: string; domainId: string }> = [];
  for (const pageId of ids) {
    const own = byPage.get(pageId) ?? [];
    const defaults = own.filter((r) => r.isDefault);
    const chosen = chooseDefaultDomainId({
      currentDefaultId: preferred.get(pageId) ?? defaults[0]?.domainId ?? null,
      attached: own.map((r) => ({ id: r.domainId, host: '', isPrimary: r.domain.isPrimary, isDefault: r.isDefault, attachedAt: r.createdAt })),
    });
    if (!chosen || (defaults.length === 1 && defaults[0].domainId === chosen)) continue;
    pairs.push({ pageId, domainId: chosen });
  }
  if (pairs.length === 0) return 0;
  await client.pageDomain.updateMany({
    where: { pageId: { in: pairs.map((p) => p.pageId) }, isDefault: true },
    data: { isDefault: false },
  });
  await client.pageDomain.updateMany({ where: { OR: pairs }, data: { isDefault: true } });
  return pairs.length;
}

interface DomainJoinRow {
  pageId: string;
  createdAt: Date;
  isDefault: boolean;
  domain: { id: string; host: string; isPrimary: boolean };
}

function stepPageIds(steps: unknown): string[] {
  if (!Array.isArray(steps)) return [];
  const ids = (steps as Array<{ pageId?: unknown }>).map((s) => s?.pageId).filter((id): id is string => typeof id === 'string');
  return [...new Set(ids)];
}

const urlDomainOf = (row: FunnelUrlRow | null) => (row?.urlPath && row.urlDomain ? row.urlDomain : null);

export class PrismaPageDomainRepository implements PageDomainPort {
  constructor(
    private readonly db: PrismaClient,
    private readonly tenantId: string,
  ) {}

  async listForPages(pageIds: string[]): Promise<Map<string, DomainRef[]>> {
    const map = new Map<string, DomainRef[]>(pageIds.map((id) => [id, []]));
    if (pageIds.length === 0) return map;
    const rows = (await this.db.pageDomain.findMany({
      where: { pageId: { in: pageIds } },
      orderBy: DOMAIN_ORDER,
      select: { pageId: true, createdAt: true, isDefault: true, domain: { select: { id: true, host: true, isPrimary: true } } },
    })) as DomainJoinRow[];
    for (const r of rows) {
      map.get(r.pageId)?.push({ ...r.domain, isDefault: r.isDefault, attachedAt: r.createdAt });
    }
    return map;
  }

  async listDomains(): Promise<Array<{ id: string; host: string; isPrimary: boolean; pageCount: number }>> {
    const rows = await this.db.domain.findMany({
      orderBy: [{ isPrimary: 'desc' }, { host: 'asc' }],
      select: { id: true, host: true, isPrimary: true, _count: { select: { pages: true } } },
    });
    return rows.map((d) => ({ id: d.id, host: d.host, isPrimary: d.isPrimary, pageCount: d._count.pages }));
  }

  async defaultDomainId(): Promise<string | null> {
    const row = await this.db.domain.findFirst({
      orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true },
    });
    return row?.id ?? null;
  }

  async findSlugConflicts(
    slug: string,
    domainIds: string[],
    exceptPageId?: string,
  ): Promise<SlugConflict[]> {
    if (domainIds.length === 0) return [];
    const where: Prisma.PageDomainWhereInput = { slug, domainId: { in: domainIds } };
    if (exceptPageId) where.pageId = { not: exceptPageId };
    const rows = await this.db.pageDomain.findMany({
      where,
      orderBy: DOMAIN_ORDER,
      select: { domain: { select: { host: true } }, page: { select: { name: true } } },
    });
    const funnels = (await this.db.funnel.findMany({
      where: { urlPath: slug, OR: [{ urlDomainId: { in: domainIds } }, { urlDomainId: null }] },
      select: { name: true, urlDomain: { select: { host: true } } },
    })) as Array<{ name: string; urlDomain: { host: string } | null }>;
    return [
      ...rows.map((r) => ({ host: r.domain.host, pageName: r.page.name })),
      ...funnels.map((f) => ({ host: f.urlDomain?.host ?? '', funnelName: f.name })),
    ];
  }

  async funnelUrlDomain(funnelId: string): Promise<{ id: string; host: string } | null> {
    const row = (await this.db.funnel.findFirst({ where: { id: funnelId }, select: FUNNEL_URL_SELECT })) as FunnelUrlRow | null;
    return urlDomainOf(row);
  }

  async attach(domainId: string, pageIds: string[]): Promise<AttachResult> {
    const ids = [...new Set(pageIds)];
    if (ids.length === 0) return { attached: [], conflicts: [] };
    return this.db.$transaction(async (tx) => {
      const result = await this.attachIn(tx, domainId, ids);
      await syncPageDefaults(tx, result.attached);
      return result;
    }, BULK_TX);
  }

  private async attachIn(
    db: Prisma.TransactionClient,
    domainId: string,
    ids: string[],
  ): Promise<AttachResult> {
    const pages = await db.page.findMany({
      where: { id: { in: ids } },
      select: { id: true, slug: true, name: true, lockedAt: true },
    });
    const locked = pages.filter((p) => p.lockedAt).map((p) => p.id);
    if (locked.length) throw new PageLockedError(locked);
    const taken = await db.pageDomain.findMany({
      where: { domainId, slug: { in: pages.map((p) => p.slug) } },
      select: { pageId: true, slug: true, page: { select: { name: true } } },
    });
    const holders = new Map(taken.map((t) => [t.slug, { pageId: t.pageId, name: t.page.name }]));
    const funnelUrls = (await db.funnel.findMany({
      where: { urlPath: { in: pages.map((p) => p.slug) }, OR: [{ urlDomainId: domainId }, { urlDomainId: null }] },
      select: { name: true, urlPath: true },
    })) as Array<{ name: string; urlPath: string | null }>;
    const funnelByPath = new Map(funnelUrls.map((f) => [f.urlPath, f.name]));
    const conflicts: AttachResult['conflicts'] = [];
    const toCreate: Array<{ tenantId: string; pageId: string; domainId: string; slug: string }> = [];
    for (const p of pages) {
      const holder = holders.get(p.slug);
      if (holder && holder.pageId !== p.id) {
        conflicts.push({ pageId: p.id, slug: p.slug, pageName: holder.name });
        continue;
      }
      if (holder) continue;
      const funnelName = funnelByPath.get(p.slug);
      if (funnelName !== undefined) {
        conflicts.push({ pageId: p.id, slug: p.slug, pageName: '', funnelName });
        continue;
      }
      holders.set(p.slug, { pageId: p.id, name: p.name });
      toCreate.push({ tenantId: this.tenantId, pageId: p.id, domainId, slug: p.slug });
    }
    // skipDuplicates absorbs a concurrent insert; the re-read below tells which rows actually landed.
    if (toCreate.length) await db.pageDomain.createMany({ data: toCreate, skipDuplicates: true });
    const rows = await db.pageDomain.findMany({
      where: { domainId, pageId: { in: pages.map((p) => p.id) } },
      select: { pageId: true },
    });
    const landed = new Set(rows.map((r) => r.pageId));
    const lost = toCreate.filter((c) => !landed.has(c.pageId));
    if (lost.length) {
      const racers = await db.pageDomain.findMany({
        where: { domainId, slug: { in: lost.map((l) => l.slug) } },
        select: { pageId: true, slug: true, page: { select: { name: true } } },
      });
      for (const l of lost) {
        const racer = racers.find((r) => r.slug === l.slug && r.pageId !== l.pageId);
        conflicts.push({ pageId: l.pageId, slug: l.slug, pageName: racer?.page.name ?? '' });
      }
    }
    const conflicted = new Set(conflicts.map((c) => c.pageId));
    const attached = pages.map((p) => p.id).filter((id) => landed.has(id) && !conflicted.has(id));
    return { attached, conflicts };
  }

  async detach(domainId: string, pageIds: string[]): Promise<void> {
    if (pageIds.length === 0) return;
    await assertPagesUnlocked(this.db as never, pageIds);
    await this.db.$transaction(async (tx) => {
      await tx.pageDomain.deleteMany({ where: { domainId, pageId: { in: pageIds } } });
      await syncPageDefaults(tx, pageIds);
    }, BULK_TX);
  }

  // Pages left with domains but no default, e.g. after a domain delete cascaded their default row.
  async repairDefaults(): Promise<number> {
    const pages = await this.db.page.findMany({
      where: { domains: { some: {}, none: { isDefault: true } } },
      select: { id: true },
    });
    let changed = 0;
    for (let i = 0; i < pages.length; i += REPAIR_BATCH) {
      const batch = pages.slice(i, i + REPAIR_BATCH).map((p) => p.id);
      changed += await this.db.$transaction((tx) => syncPageDefaults(tx, batch), BULK_TX);
    }
    return changed;
  }

  async coveragePages(pageIds: string[]): Promise<CoveragePage[]> {
    if (pageIds.length === 0) return [];
    const pages = await this.db.page.findMany({ where: { id: { in: pageIds } }, select: { id: true, name: true, type: true } });
    const domains = await this.listForPages(pageIds);
    return pages.map((p) => ({ id: p.id, name: p.name, type: p.type.toUpperCase(), domains: domains.get(p.id) ?? [] }));
  }

  async funnelCoveragePages(pageId: string): Promise<FunnelCoverage[]> {
    const funnels = (await this.db.funnel.findMany({ select: { name: true, steps: true, ...FUNNEL_URL_SELECT } })) as Array<{ name: string; steps: unknown } & FunnelUrlRow>;
    const relevant = funnels
      .map((f) => ({ name: f.name, pageIds: stepPageIds(f.steps), urlDomain: urlDomainOf(f) }))
      .filter((f) => f.pageIds.includes(pageId));
    if (relevant.length === 0) return [];
    const ids = [...new Set(relevant.flatMap((f) => f.pageIds))];
    const pages = await this.db.page.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, type: true } });
    const byId = new Map(pages.map((p) => [p.id, p]));
    const domains = await this.listForPages(ids);
    return relevant.map((f) => ({
      funnelName: f.name,
      urlDomain: f.urlDomain,
      pages: f.pageIds.flatMap((id) => {
        const p = byId.get(id);
        return p ? [{ id, name: p.name, type: p.type.toUpperCase(), domains: domains.get(id) ?? [] }] : [];
      }),
    }));
  }
}
