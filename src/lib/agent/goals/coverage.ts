import type { VisibleFunnels } from '@/lib/plugins/types';
import type { WatchView } from '../watches/types';

export const COVERAGE_TOOLS: readonly string[] = ['list_live_pages', 'list_live_links'];

// The live pages the suggestion is computed on: sessions in the last 3 days, at least 1 visit, any traffic.
const LIVE_DAYS = 3;
const LIVE_MIN_VISITS = 1;

export interface LivePage {
  pageId: string;
  name: string;
  funnelIds: string[];
  hosts: string[];
}

export interface CoverageScope {
  // Funnels the watch owner can see: the list tool runs with the owner's access.
  visible: VisibleFunnels;
  livePages: number;
}

type Guard = Pick<WatchView, 'state' | 'spec' | 'ownerId'>;

const argText = (value: unknown): string | undefined | null => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') return null;
  return value.trim() || undefined;
};

const argNumber = (value: unknown): number | undefined | null => {
  if (value === undefined || value === null) return undefined;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
};

const canSee = (visible: VisibleFunnels, funnelId: string) => visible.all || visible.funnelIds.includes(funnelId);

// Args that narrow the list below the live pages (or that the tool would reject) cover nothing.
function narrows(args: Record<string, unknown>, livePages: number): boolean {
  if (args.adOnly !== undefined && args.adOnly !== false) return true;
  const days = argNumber(args.days);
  const minVisits = argNumber(args.minVisits);
  const limit = argNumber(args.limit);
  if (days === null || minVisits === null || limit === null) return true;
  if (days !== undefined && days < LIVE_DAYS) return true;
  if (minVisits !== undefined && minVisits > LIVE_MIN_VISITS) return true;
  return limit !== undefined && limit < livePages;
}

const isGuard = (watch: Pick<WatchView, 'state' | 'spec'>) =>
  watch.state !== 'paused' && !!watch.spec.forEach && COVERAGE_TOOLS.includes(watch.spec.forEach.tool);

// Mirrors how list_live_pages narrows by funnelId and host for the owner; a value it would reject covers nothing.
export function coversPage(watch: Guard, page: LivePage, scope: CoverageScope): boolean {
  if (!isGuard(watch)) return false;
  const args = (watch.spec.forEach!.args ?? {}) as Record<string, unknown>;
  if (narrows(args, scope.livePages)) return false;
  const funnelId = argText(args.funnelId);
  const host = argText(args.host)?.toLowerCase();
  if (funnelId === null || host === null) return false;
  if (funnelId && (!canSee(scope.visible, funnelId) || !page.funnelIds.includes(funnelId))) return false;
  if (!scope.visible.all && !page.funnelIds.some((id) => canSee(scope.visible, id))) return false;
  if (host && !page.hosts.includes(host)) return false;
  return true;
}

export async function uncoveredLivePages(
  pages: LivePage[],
  watches: Guard[],
  visibleFor: (ownerId: string) => Promise<VisibleFunnels>,
): Promise<LivePage[]> {
  const guards = watches.filter(isGuard);
  const owners = [...new Set(guards.map((w) => w.ownerId))];
  const visible = new Map(await Promise.all(owners.map(async (id) => [id, await visibleFor(id)] as const)));
  return pages.filter((p) => !guards.some((w) => coversPage(w, p, { visible: visible.get(w.ownerId)!, livePages: pages.length })));
}
