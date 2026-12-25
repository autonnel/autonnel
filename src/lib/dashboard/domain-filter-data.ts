import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import {
  DOMAIN_PARAM,
  funnelIdsForPages,
  resolveDomainParam,
  resolveDomainParams,
  type DomainOption,
  type DomainScope,
} from './domain-filter';

export async function loadDomainOptions(): Promise<DomainOption[]> {
  const rows = await getTenantPrisma().domain.findMany({
    orderBy: [{ isPrimary: 'desc' }, { host: 'asc' }],
    select: { id: true, host: true },
  });
  return rows.map((r) => ({ id: r.id, host: r.host.toLowerCase() }));
}

async function loadFunnelsWithPageTypes() {
  const db = getTenantPrisma();
  const [funnels, pages] = await Promise.all([
    db.funnel.findMany({ select: { id: true, steps: true, urlDomainId: true } }),
    db.page.findMany({ select: { id: true, type: true } }),
  ]);
  return { funnels, typeById: new Map(pages.map((p) => [p.id, String(p.type)])) };
}

export async function loadDomainScope(host: string, options: DomainOption[]): Promise<DomainScope> {
  const domain = options.find((o) => o.host === host);
  if (!domain) return { host, pageIds: [], funnelIds: [] };
  const [attachments, { funnels, typeById }] = await Promise.all([
    getTenantPrisma().pageDomain.findMany({ where: { domainId: domain.id }, select: { pageId: true } }),
    loadFunnelsWithPageTypes(),
  ]);
  const pageIds = [...new Set(attachments.map((a) => a.pageId))];
  return { host, pageIds, funnelIds: funnelIdsForPages(funnels, pageIds, typeById, [domain.id]) };
}

export interface MultiDomainScope {
  hosts: string[];
  funnelIds: string[];
}

export interface MultiDomainFilterState {
  options: DomainOption[];
  scope: MultiDomainScope | null;
}

export async function loadMultiDomainFilter(url: URL): Promise<MultiDomainFilterState> {
  const options = await loadDomainOptions().catch(() => [] as DomainOption[]);
  const hosts = resolveDomainParams(url.searchParams.getAll(DOMAIN_PARAM), options);
  if (hosts.length === 0) return { options, scope: null };
  const domainIds = options.filter((o) => hosts.includes(o.host)).map((o) => o.id);
  try {
    const [attachments, { funnels, typeById }] = await Promise.all([
      getTenantPrisma().pageDomain.findMany({ where: { domainId: { in: domainIds } }, select: { pageId: true } }),
      loadFunnelsWithPageTypes(),
    ]);
    return { options, scope: { hosts, funnelIds: funnelIdsForPages(funnels, attachments.map((a) => a.pageId), typeById, domainIds) } };
  } catch {
    return { options, scope: { hosts, funnelIds: [] } };
  }
}

export interface DomainFilterState {
  options: DomainOption[];
  scope: DomainScope | null;
}

export async function loadDomainFilter(url: URL): Promise<DomainFilterState> {
  const options = await loadDomainOptions().catch(() => [] as DomainOption[]);
  const host = resolveDomainParam(url.searchParams.get(DOMAIN_PARAM), options);
  if (!host) return { options, scope: null };
  const scope = await loadDomainScope(host, options).catch(() => ({ host, pageIds: [], funnelIds: [] }));
  return { options, scope };
}
