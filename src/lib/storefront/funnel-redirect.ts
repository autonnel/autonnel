import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { getCurrentTenantId } from '@/lib/tenant/context';
import { getCache, CACHE_TTL } from '@/lib/adapters/cache';
import { buildFunnelRedirectCacheKey } from '@/lib/adapters/cache/page-host-keys';
import { nextStepInWorkflow } from '@/lib/funnel-step-order';
import { nextStepHref, type NextStepTarget } from './next-step-href';
import { loadPageHosts } from './sibling-hosts';

export interface FunnelRedirectTarget extends NextStepTarget {
  funnelId: string;
  nextPageId: string;
}

export type FunnelRedirectLookup =
  | { ok: true; target: FunnelRedirectTarget }
  | { ok: false; status: number; message: string };

interface FunnelStepJson {
  stepSlug?: string;
  pageId?: string;
}

async function lookupTarget(funnelId: string, stepSlug: string): Promise<FunnelRedirectLookup> {
  const db = getTenantPrisma();
  const funnel = (await db.funnel.findFirst({ where: { id: funnelId }, select: { id: true, steps: true } })) as
    | { id: string; steps: unknown }
    | null;
  const steps = Array.isArray(funnel?.steps) ? (funnel!.steps as FunnelStepJson[]) : [];
  const current = steps.find((s) => s?.stepSlug === stepSlug);
  if (!current?.pageId) return { ok: false, status: 404, message: 'Redirect not found' };

  const ids = steps.map((s) => s?.pageId).filter((id): id is string => !!id);
  const pages = await db.page.findMany({ where: { id: { in: ids } }, select: { id: true, type: true, slug: true } });
  const typeById = new Map(pages.map((p) => [p.id, p.type as string | null]));
  const { next } = nextStepInWorkflow(steps, typeById, current.pageId);
  if (!next?.pageId) return { ok: false, status: 404, message: 'No next step in funnel' };

  const nextPage = pages.find((p) => p.id === next.pageId);
  if (!nextPage) return { ok: false, status: 404, message: 'Next page not found' };

  const nextHosts = (await loadPageHosts([nextPage.id])).get(nextPage.id) ?? [];
  return { ok: true, target: { funnelId, nextPageId: nextPage.id, nextSlug: nextPage.slug, nextHosts } };
}

export async function resolveFunnelRedirectTarget(funnelId: string, stepSlug: string): Promise<FunnelRedirectLookup> {
  const key = buildFunnelRedirectCacheKey(getCurrentTenantId(), funnelId, stepSlug);
  const cache = getCache();
  const hit = await cache.get<FunnelRedirectTarget>(key);
  if (hit) return { ok: true, target: hit };
  const found = await lookupTarget(funnelId, stepSlug);
  // A target without hosts is not pinned for the full TTL: during an upgrade its pages may not be attached yet.
  if (found.ok) {
    await cache.set(key, found.target, found.target.nextHosts.length > 0 ? CACHE_TTL.REDIRECT : CACHE_TTL.NOT_FOUND);
  }
  return found;
}

export type FunnelRedirect = { status: 302; location: string } | { status: 404; message: string };

export function buildFunnelRedirect(input: {
  target: FunnelRedirectTarget;
  requestHost: string;
  search: string;
  cookieAnid: string | null;
}): FunnelRedirect {
  const href = nextStepHref({ requestHost: input.requestHost, ...input.target });
  if (!href) return { status: 404, message: 'Next page has no domain' };

  const params = new URLSearchParams(input.search);
  const urlAnid = params.get('anid');
  params.delete('anid');
  params.delete('goid');
  params.set('funnelId', input.target.funnelId);
  // The anid cookie is per host, so identity has to ride in the URL onto another domain,
  // and onto the same one when the browser sent no cookie.
  const anid = input.cookieAnid || urlAnid;
  if (anid && (!href.startsWith('/') || !input.cookieAnid)) params.set('anid', anid);

  return { status: 302, location: `${href}${href.includes('?') ? '&' : '?'}${params.toString()}` };
}
