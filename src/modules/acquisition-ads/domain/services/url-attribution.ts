// Ads are attributed to a funnel by their destination URL. Slugs are unique per domain, so the
// (host, path) pair is matched against the pages attached to that host first; a bare path is only
// trusted when exactly one page in the tenant serves it (tracker redirects, unknown hosts).

export type MatchState = 'MATCHED' | 'AMBIGUOUS' | 'UNMATCHED';

export interface PageRef {
  id: string;
  slug: string;
  /** Hosts the page is attached to (PageDomain). */
  hosts?: string[];
}

export interface FunnelRef {
  id: string;
  steps: unknown;
  /** The funnel's own address, if it has one. */
  url?: { domain: string; path: string } | null;
}

export interface PageIndex {
  pageIdByHostPath: Map<string, string>;
  pageIdsByPath: Map<string, Set<string>>;
  funnelIdsByPageId: Map<string, string[]>;
  funnelIdByHostPath: Map<string, string>;
}

export interface UrlMatch {
  normalizedPath: string | null;
  pageId: string | null;
  funnelId: string | null;
  candidateFunnelIds: string[];
  state: MatchState;
}

export function normalizePath(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  // Shape check: input must be a URL (with scheme) or a path (starting with /). new URL does not
  // throw on junk like 'not a url', it percent-encodes it into a path, so this is the only guard.
  if (!/^([a-z][a-z0-9+.-]*:|\/)/i.test(trimmed)) return null;

  let pathname: string;
  try {
    // A relative base lets a bare path parse with the same rules as an absolute URL.
    pathname = new URL(trimmed, 'https://placeholder.invalid').pathname;
  } catch {
    return null;
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    decoded = pathname;
  }

  const lowered = decoded.toLowerCase();
  if (lowered === '/') return '/';
  const withoutTrailing = lowered.replace(/\/+$/, '');
  return withoutTrailing === '' ? '/' : withoutTrailing;
}

export function normalizeHost(rawUrl: string | null | undefined): string | null {
  const trimmed = rawUrl?.trim();
  if (!trimmed || !/^([a-z][a-z0-9+.-]*:)?\/\//i.test(trimmed)) return null;
  try {
    return new URL(trimmed, 'https://placeholder.invalid').host.toLowerCase() || null;
  } catch {
    return null;
  }
}

function funnelIdParam(rawUrl: string | null | undefined): string | null {
  try {
    return new URL((rawUrl ?? '').trim(), 'https://placeholder.invalid').searchParams.get('funnelId');
  } catch {
    return null;
  }
}

function hostPathKey(host: string, path: string): string {
  return `${host.toLowerCase()}${path}`;
}

function pathForSlug(slug: string): string {
  const normalized = normalizePath(slug.startsWith('/') ? slug : `/${slug}`);
  return normalized ?? '/';
}

export function buildPageIndex(pages: PageRef[], funnels: FunnelRef[]): PageIndex {
  const pageIdByHostPath = new Map<string, string>();
  const pageIdsByPath = new Map<string, Set<string>>();
  for (const page of pages) {
    if (!page.slug) continue;
    const path = pathForSlug(page.slug);
    const ids = pageIdsByPath.get(path) ?? new Set<string>();
    ids.add(page.id);
    pageIdsByPath.set(path, ids);
    for (const host of page.hosts ?? []) pageIdByHostPath.set(hostPathKey(host, path), page.id);
  }

  const funnelIdsByPageId = new Map<string, string[]>();
  const funnelIdByHostPath = new Map<string, string>();
  for (const funnel of funnels) {
    if (funnel.url) funnelIdByHostPath.set(hostPathKey(funnel.url.domain, pathForSlug(funnel.url.path)), funnel.id);
    const steps = Array.isArray(funnel.steps) ? (funnel.steps as Array<{ pageId?: string }>) : [];
    const seen = new Set<string>();
    for (const step of steps) {
      const pageId = step?.pageId;
      if (!pageId || seen.has(pageId)) continue;
      seen.add(pageId);
      const list = funnelIdsByPageId.get(pageId) ?? [];
      list.push(funnel.id);
      funnelIdsByPageId.set(pageId, list);
    }
  }

  return { pageIdByHostPath, pageIdsByPath, funnelIdsByPageId, funnelIdByHostPath };
}

export function resolvePageId(index: PageIndex, host: string | null, path: string): string | null {
  if (host) {
    const hit = index.pageIdByHostPath.get(hostPathKey(host, path));
    if (hit) return hit;
  }
  const ids = index.pageIdsByPath.get(path);
  return ids && ids.size === 1 ? [...ids][0] : null;
}

export function matchPath(rawUrl: string | null | undefined, index: PageIndex): UrlMatch {
  const normalizedPath = normalizePath(rawUrl);
  if (!normalizedPath) {
    return { normalizedPath: null, pageId: null, funnelId: null, candidateFunnelIds: [], state: 'UNMATCHED' };
  }

  const host = normalizeHost(rawUrl);
  const key = host ? hostPathKey(host, normalizedPath) : null;
  const urlFunnelId = key && !index.pageIdByHostPath.has(key) ? index.funnelIdByHostPath.get(key) : undefined;
  if (urlFunnelId) {
    return { normalizedPath, pageId: null, funnelId: urlFunnelId, candidateFunnelIds: [urlFunnelId], state: 'MATCHED' };
  }

  const pageId = resolvePageId(index, host, normalizedPath);
  if (!pageId) {
    return { normalizedPath, pageId: null, funnelId: null, candidateFunnelIds: [], state: 'UNMATCHED' };
  }

  const candidateFunnelIds = index.funnelIdsByPageId.get(pageId) ?? [];
  if (candidateFunnelIds.length === 1) {
    return { normalizedPath, pageId, funnelId: candidateFunnelIds[0], candidateFunnelIds, state: 'MATCHED' };
  }
  const named = funnelIdParam(rawUrl);
  if (named && candidateFunnelIds.includes(named)) {
    return { normalizedPath, pageId, funnelId: named, candidateFunnelIds, state: 'MATCHED' };
  }
  if (candidateFunnelIds.length > 1) {
    return { normalizedPath, pageId, funnelId: null, candidateFunnelIds, state: 'AMBIGUOUS' };
  }
  return { normalizedPath, pageId, funnelId: null, candidateFunnelIds: [], state: 'UNMATCHED' };
}
