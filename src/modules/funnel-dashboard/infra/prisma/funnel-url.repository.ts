import { entryPageIdOf, type OrderableStep } from '@/lib/funnel-step-order';
import type { FunnelUrlInput, FunnelUrlTarget } from '@/lib/funnels/funnel-url';
import { FunnelUrlError, normalizeFunnelUrlPath } from '@/lib/funnels/funnel-url-path';
import { PAGE_SLUG_MAX } from '@/contracts/pages';
import { checkoutEntryMessage } from '@/modules/authoring/domain/page-domains';
import type { FunnelUrlPort } from '../../application/ports';

type Client = ReturnType<typeof import('../../../platform/infra/prisma-tenant-extension').getTenantPrisma>;

interface ArmGapPort {
  gapForFunnelUrl(funnelId: string, domain: { id: string; host: string }): Promise<{ pageName: string; missing: string[] } | null>;
}

export class PrismaFunnelUrls implements FunnelUrlPort {
  constructor(
    private readonly db: Client,
    private readonly arms: ArmGapPort,
    readonly changed: () => Promise<void>,
  ) {}

  async resolve(input: FunnelUrlInput, funnelId: string | null): Promise<FunnelUrlTarget> {
    if (!input || typeof input !== 'object' || typeof input.path !== 'string' || (input.domain != null && typeof input.domain !== 'string')) {
      throw new FunnelUrlError(400, 'A funnel URL needs a path, and a domain unless it follows the first page');
    }
    const path = normalizeFunnelUrlPath(input.path);
    const host = input.domain?.trim().toLowerCase();
    if (!host) {
      await this.assertFree(null, path, funnelId);
      return { domainId: null, path };
    }
    const domain = await this.db.domain.findFirst({ where: { host }, select: { id: true, host: true } });
    if (!domain) throw new FunnelUrlError(400, `Unknown domain "${host}"`);
    await this.assertFree(domain, path, funnelId);
    if (funnelId) {
      await this.assertCheckoutOnDomain(domain, funnelId);
      const gap = await this.arms.gapForFunnelUrl(funnelId, domain);
      if (gap) throw new FunnelUrlError(400, `Experiment variant page "${gap.pageName}" must be attached to ${domain.host} before the funnel URL can use it`);
    }
    return { domainId: domain.id, path };
  }

  async suggest(funnelId: string, addedPageId?: string): Promise<FunnelUrlTarget | null> {
    const funnel = await this.db.funnel.findFirst({ where: { id: funnelId }, select: { steps: true, urlPath: true } });
    if (!funnel || funnel.urlPath) return null;
    const steps = Array.isArray(funnel.steps) ? (funnel.steps as OrderableStep[]).filter(Boolean) : [];
    const pages = (await this.db.page.findMany({
      where: { id: { in: steps.map((s) => s.pageId).filter((id): id is string => !!id) } },
      select: { id: true, slug: true, type: true },
    })) as Array<{ id: string; slug: string; type: string }>;
    const entries = pages.filter((p) => entryPageIdOf([{ pageId: p.id }], new Map([[p.id, p.type]])));
    if (addedPageId && (entries.length !== 1 || entries[0].id !== addedPageId)) return null;
    const entryId = entryPageIdOf(steps, new Map(pages.map((p) => [p.id, p.type])));
    const entry = pages.find((p) => p.id === entryId);
    return entry ? this.resolve({ path: await this.freePath(entry.slug, funnelId) }, funnelId) : null;
  }

  private async freePath(slug: string, funnelId: string): Promise<string> {
    const base = slug.replace(/^\/+|\/+$/g, '').slice(0, PAGE_SLUG_MAX - 5);
    try {
      normalizeFunnelUrlPath(base);
      normalizeFunnelUrlPath(`${base}-2`);
    } catch {
      return `f-${funnelId.slice(-8)}`;
    }
    const [pages, funnels] = await Promise.all([
      this.db.page.findMany({
        where: { OR: [{ slug: { startsWith: `${base}-` } }, { slug: { startsWith: `/${base}-` } }] },
        select: { slug: true },
      }),
      this.db.funnel.findMany({ where: { urlPath: { startsWith: `${base}-` } }, select: { urlPath: true } }),
    ]);
    const taken = new Set([...pages.map((p) => p.slug.replace(/^\/+/, '')), ...funnels.map((f) => f.urlPath)]);
    let n = 2;
    while (taken.has(`${base}-${n}`)) n++;
    return `${base}-${n}`;
  }

  // Without a domain the path must be free on every domain, because the first page can move to any of them.
  private async assertFree(domain: { id: string; host: string } | null, path: string, funnelId: string | null): Promise<void> {
    const address = domain ? `${domain.host}/${path}` : `/${path}`;
    const page = (await this.db.pageDomain.findFirst({
      where: { ...(domain ? { domainId: domain.id } : {}), slug: { in: [path, `/${path}`] } },
      select: { page: { select: { name: true } } },
    })) as { page: { name: string } } | null;
    if (page) throw new FunnelUrlError(409, `${address} is already the address of page "${page.page.name}"`);
    const funnel = await this.db.funnel.findFirst({
      where: {
        urlPath: path,
        ...(domain ? { OR: [{ urlDomainId: domain.id }, { urlDomainId: null }] } : {}),
        ...(funnelId ? { id: { not: funnelId } } : {}),
      },
      select: { name: true },
    });
    if (funnel) throw new FunnelUrlError(409, `${address} is already the URL of funnel "${funnel.name}"`);
  }

  private async assertCheckoutOnDomain(domain: { id: string; host: string }, funnelId: string): Promise<void> {
    const funnel = await this.db.funnel.findFirst({ where: { id: funnelId }, select: { steps: true } });
    const steps = Array.isArray(funnel?.steps) ? (funnel.steps as OrderableStep[]) : [];
    if (steps.length === 0) return;
    const pages = (await this.db.page.findMany({
      where: { id: { in: steps.map((s) => s.pageId).filter((id): id is string => !!id) } },
      select: { id: true, name: true, type: true, domains: { select: { domainId: true } } },
    })) as Array<{ id: string; name: string; type: string; domains: Array<{ domainId: string }> }>;
    const entryId = entryPageIdOf(steps, new Map(pages.map((p) => [p.id, p.type])));
    const entry = pages.find((p) => p.id === entryId);
    if (entry?.type.toUpperCase() !== 'CHECKOUT' || entry.domains.some((d) => d.domainId === domain.id)) return;
    throw new FunnelUrlError(400, checkoutEntryMessage(entry.name, domain.host));
  }
}
