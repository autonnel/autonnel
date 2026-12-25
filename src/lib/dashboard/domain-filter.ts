export const DOMAIN_PARAM = 'domain';

export interface DomainOption {
  id: string;
  host: string;
}

export interface DomainScope {
  host: string;
  pageIds: string[];
  funnelIds: string[];
}

const URL_HOST_PATTERN = '^[a-z][a-z0-9+.-]*://(?:[^/?#@]*@)?([^/?#:]+)';

export function urlHostSql(expr: string): string {
  return `substring(lower(${expr}) from '${URL_HOST_PATTERN}')`;
}

export function orderHostSql(alias: string): string {
  return `COALESCE(NULLIF(lower(${alias}."attribution"->>'storefrontHost'), ''), ${urlHostSql(`${alias}."attribution"->>'firstSeenUrl'`)})`;
}

// Events match on the host the visitor actually loaded: a page attached to several domains
// would otherwise count each visit once per domain.
export function eventHostClause(host: string | null | undefined, params: unknown[], column = '"url"'): string {
  if (!host) return '';
  params.push(host);
  return ` AND ${urlHostSql(column)} = $${params.length}`;
}

export function orderHostClause(host: string | null | undefined, params: unknown[], alias = 'o'): string {
  if (!host) return '';
  params.push(host);
  return ` AND ${orderHostSql(alias)} = $${params.length}`;
}

// Fewer than two domains means there is nothing to choose between, so the param is ignored
// and the dashboards stay unfiltered.
export function resolveDomainParam(raw: string | null | undefined, options: DomainOption[]): string | null {
  if (options.length < 2) return null;
  const host = raw?.trim().toLowerCase();
  if (!host) return null;
  return options.some((o) => o.host === host) ? host : null;
}

export function resolveDomainParams(raws: Iterable<string | null | undefined>, options: DomainOption[]): string[] {
  const hosts = new Set<string>();
  for (const raw of raws) {
    const host = resolveDomainParam(raw, options);
    if (host) hosts.add(host);
  }
  return [...hosts];
}

// Ads land on a funnel's landing pages, so those decide which domain a funnel belongs to. Shared
// pages (error, thank-you, a common checkout) are attached to many domains and would otherwise pull
// every funnel that uses them onto each of those domains. A funnel also belongs to the domain of its own URL.
const ENTRY_PAGE_TYPES = ['CUSTOM', 'CHECKOUT'];

export function stepPageIds(steps: unknown): string[] {
  if (!Array.isArray(steps)) return [];
  return steps
    .map((s) => (s && typeof s === 'object' ? (s as { pageId?: unknown }).pageId : null))
    .filter((id): id is string => typeof id === 'string' && id.length > 0);
}

export function entryPageIds(pageIds: string[], typeById: Map<string, string>): string[] {
  for (const type of ENTRY_PAGE_TYPES) {
    const matched = pageIds.filter((id) => typeById.get(id) === type);
    if (matched.length > 0) return matched;
  }
  return pageIds;
}

export function funnelIdsForPages(
  funnels: Array<{ id: string; steps: unknown; urlDomainId?: string | null }>,
  pageIds: Iterable<string>,
  typeById: Map<string, string> = new Map(),
  domainIds: string[] = [],
): string[] {
  const attached = new Set(pageIds);
  return funnels
    .filter((f) => (f.urlDomainId && domainIds.includes(f.urlDomainId)) || entryPageIds(stepPageIds(f.steps), typeById).some((id) => attached.has(id)))
    .map((f) => f.id);
}
