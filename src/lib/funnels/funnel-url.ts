export interface FunnelUrl {
  /** null: the URL has no domain of its own and follows the first page's. */
  domainId: string | null;
  domain: string;
  /** Without a leading slash, like a page slug. */
  path: string;
}

export interface FunnelUrlInput {
  /** Omit it to follow the first page's domain. */
  domain?: string | null;
  path: string;
}

/** What is stored: a path, and a domain unless the URL follows the first page's. */
export type FunnelUrlTarget = Pick<FunnelUrl, 'domainId' | 'path'>;

// Prisma select for the columns funnelUrlOf reads. Pass rows through withFollowedDomains first.
export const FUNNEL_URL_SELECT = { urlPath: true, urlDomain: { select: { id: true, host: true } } } as const;

export interface FunnelUrlRow {
  urlPath?: string | null;
  urlDomain?: { id: string; host: string } | null;
  urlFollowsPage?: boolean;
}

export function funnelUrlOf(row: FunnelUrlRow): FunnelUrl | null {
  return row.urlDomain && row.urlPath ? { domainId: row.urlFollowsPage ? null : row.urlDomain.id, domain: row.urlDomain.host, path: row.urlPath } : null;
}

export function funnelUrlHref(url: { domain: string; path: string }): string {
  return `${url.domain.includes('localhost') ? 'http' : 'https'}://${url.domain}/${url.path}`;
}
