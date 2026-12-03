import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';

// Hosts the current page links to across domains: the next step's hosts minus the request host.
export function siblingHostsFor(nextHosts: string[], requestHost: string): string[] {
  const current = requestHost.toLowerCase();
  return [...new Set(nextHosts.map((h) => h.toLowerCase()))].filter((h) => h !== current);
}

interface HostPreference {
  isDefault?: boolean;
  domain: { isPrimary: boolean };
}

// Page default domain first, then the tenant primary, then attach order (rows arrive in attach order).
function byHostPreference<T extends HostPreference>(rows: T[]): T[] {
  const rank = (r: T) => (r.isDefault ? 0 : r.domain.isPrimary ? 1 : 2);
  return rows.map((r, i) => ({ r, i })).sort((a, b) => rank(a.r) - rank(b.r) || a.i - b.i).map((x) => x.r);
}

export async function loadPageHosts(pageIds: string[]): Promise<Map<string, string[]>> {
  const hosts = new Map<string, string[]>(pageIds.map((id) => [id, []]));
  if (pageIds.length === 0) return hosts;
  const rows = await getTenantPrisma().pageDomain.findMany({
    where: { pageId: { in: pageIds } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { pageId: true, isDefault: true, domain: { select: { host: true, isPrimary: true } } },
  });
  for (const r of byHostPreference(rows)) hosts.get(r.pageId)?.push(r.domain.host.toLowerCase());
  return hosts;
}

// Where to open a page on the storefront: `preferredHost` when the page is attached there, else its
// preferred domain, with the slug the page has on that domain. Pages with no domain are absent.
export async function loadPageEntryUrls(pageIds: string[], preferredHost?: string | null): Promise<Map<string, string>> {
  const urls = new Map<string, string>();
  if (pageIds.length === 0) return urls;
  const rows = await getTenantPrisma().pageDomain.findMany({
    where: { pageId: { in: pageIds } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { pageId: true, slug: true, isDefault: true, domain: { select: { host: true, isPrimary: true } } },
  });
  const preferred = preferredHost?.toLowerCase();
  const ordered = byHostPreference(rows);
  const first = preferred ? [...ordered.filter((r) => r.domain.host.toLowerCase() === preferred), ...ordered] : ordered;
  for (const r of first) {
    if (!urls.has(r.pageId)) urls.set(r.pageId, `https://${r.domain.host.toLowerCase()}/${r.slug.replace(/^\/+/, '')}`);
  }
  return urls;
}
