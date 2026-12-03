import type { VisibleFunnels } from '@/lib/plugins/types';
import type { WatchView } from '../watches/types';
import { uncoveredLivePages, type LivePage } from './coverage';
import type { GoalView } from './repository';

export const UNCOVERED_PAGES = 'uncovered_pages';
export const SUGGESTION_PAGE_IDS_MAX = 200;
export const SUGGESTION_NAMES_MAX = 5;
export const SUGGESTION_PROMPT_NAMES_MAX = 20;
export const COVERAGE_DAYS = 3;
export const COVERAGE_MIN_VISITS = 1;

// `day` is the site day the pages were computed on; the daily job runs again on another day.
export interface UncoveredPagesData {
  pageIds: string[];
  count: number;
  day: string;
}

export interface Dismissal {
  userId: string;
  pageIds: string[];
}

export interface StoredSuggestion {
  data: UncoveredPagesData;
  dismissedBy: Dismissal[];
}

export interface SuggestionStore {
  get(kind: string): Promise<StoredSuggestion | null>;
  put(kind: string, data: UncoveredPagesData): Promise<void>;
  remove(kind: string): Promise<void>;
  setDismissed(kind: string, dismissedBy: Dismissal[]): Promise<void>;
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

function parseData(raw: unknown): UncoveredPagesData {
  const d = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    pageIds: strings(d.pageIds),
    count: typeof d.count === 'number' ? d.count : 0,
    day: typeof d.day === 'string' ? d.day : '',
  };
}

function parseDismissals(raw: unknown): Dismissal[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((d): d is Record<string, unknown> => !!d && typeof d === 'object' && typeof (d as Dismissal).userId === 'string')
    .map((d) => ({ userId: d.userId as string, pageIds: strings(d.pageIds) }));
}

export class SuggestionRepository implements SuggestionStore {
  constructor(private readonly db: any, private readonly tenantId: string) {}

  async get(kind: string): Promise<StoredSuggestion | null> {
    const row = await this.db.agentSuggestion.findFirst({ where: { kind } });
    return row ? { data: parseData(row.data), dismissedBy: parseDismissals(row.dismissedBy) } : null;
  }

  async put(kind: string, data: UncoveredPagesData): Promise<void> {
    await this.db.agentSuggestion.upsert({
      where: { tenantId_kind: { tenantId: this.tenantId, kind } },
      create: { tenantId: this.tenantId, kind, data },
      update: { data },
    });
  }

  async remove(kind: string): Promise<void> {
    await this.db.agentSuggestion.deleteMany({ where: { kind } });
  }

  async setDismissed(kind: string, dismissedBy: Dismissal[]): Promise<void> {
    await this.db.agentSuggestion.updateMany({ where: { kind }, data: { dismissedBy } });
  }
}

export interface RefreshDeps {
  store: SuggestionStore;
  day(): Promise<string>;
  // One computation per tenant and site day, also when no row is stored because nothing was uncovered.
  claimDay(day: string): Promise<boolean>;
  livePages(): Promise<LivePage[]>;
  watches(): Promise<Array<Pick<WatchView, 'state' | 'spec' | 'ownerId'>>>;
  visibleFor(ownerId: string): Promise<VisibleFunnels>;
}

export async function refreshUncoveredPages(deps: RefreshDeps): Promise<{ ran: boolean; count: number }> {
  const day = await deps.day();
  const current = await deps.store.get(UNCOVERED_PAGES);
  if (current?.data.day === day) return { ran: false, count: 0 };
  if (!(await deps.claimDay(day))) return { ran: false, count: 0 };
  const [pages, watches] = await Promise.all([deps.livePages(), deps.watches()]);
  const uncovered = await uncoveredLivePages(pages, watches, (ownerId) => deps.visibleFor(ownerId));
  if (uncovered.length === 0) await deps.store.remove(UNCOVERED_PAGES);
  else {
    await deps.store.put(UNCOVERED_PAGES, {
      pageIds: uncovered.slice(0, SUGGESTION_PAGE_IDS_MAX).map((p) => p.pageId),
      count: uncovered.length,
      day,
    });
  }
  return { ran: true, count: uncovered.length };
}

export interface Viewer {
  userId: string;
  visible: VisibleFunnels;
}

export interface ViewerDeps {
  store: SuggestionStore;
  funnels(): Promise<Array<{ id: string; steps: unknown }>>;
  pageNames(ids: string[]): Promise<Map<string, string>>;
  goals(ownerId: string): Promise<GoalView[]>;
  goalWatches(goalIds: string[]): Promise<Array<Pick<WatchView, 'goalId' | 'spec'>>>;
}

export interface SuggestionWire {
  kind: typeof UNCOVERED_PAGES;
  count: number;
  pageNames: string[];
  // Up to 20 names for the message the panel sends to the assistant.
  promptNames: string[];
  goal?: { id: string; text: string; conversationId: string };
}

async function pagesInVisibleFunnels(funnelIds: string[], deps: ViewerDeps): Promise<Set<string>> {
  const seen = new Set(funnelIds);
  const out = new Set<string>();
  for (const funnel of await deps.funnels()) {
    if (!seen.has(funnel.id) || !Array.isArray(funnel.steps)) continue;
    for (const step of funnel.steps as Array<{ pageId?: unknown }>) {
      if (step && typeof step.pageId === 'string') out.add(step.pageId);
    }
  }
  return out;
}

// Pages without a funnel are shown only to users who see every funnel, as in list_live_pages.
async function viewerPages(viewer: Viewer, stored: StoredSuggestion, deps: ViewerDeps) {
  const allowed = viewer.visible.all ? null : await pagesInVisibleFunnels(viewer.visible.funnelIds, deps);
  const candidates = allowed ? stored.data.pageIds.filter((id) => allowed.has(id)) : stored.data.pageIds;
  const names = candidates.length ? await deps.pageNames(candidates) : new Map<string, string>();
  const ids = candidates.filter((id) => names.has(id));
  const count = viewer.visible.all ? Math.max(ids.length, stored.data.count - (stored.data.pageIds.length - ids.length)) : ids.length;
  return { ids, names, count };
}

async function goalFor(userId: string, deps: ViewerDeps): Promise<SuggestionWire['goal']> {
  const goals = (await deps.goals(userId))
    .filter((g) => g.status === 'active' && g.conversationId)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  if (goals.length === 0) return undefined;
  const watches = await deps.goalWatches(goals.map((g) => g.id));
  const goal = goals.find((g) => watches.some((w) => w.goalId === g.id && w.spec.forEach));
  return goal ? { id: goal.id, text: goal.text, conversationId: goal.conversationId! } : undefined;
}

export async function suggestionFor(viewer: Viewer, deps: ViewerDeps): Promise<SuggestionWire | null> {
  const stored = await deps.store.get(UNCOVERED_PAGES);
  if (!stored) return null;
  const { ids, names, count } = await viewerPages(viewer, stored, deps);
  if (ids.length === 0) return null;
  const dismissed = stored.dismissedBy.find((d) => d.userId === viewer.userId);
  if (dismissed && ids.every((id) => dismissed.pageIds.includes(id))) return null;
  const goal = await goalFor(viewer.userId, deps);
  return {
    kind: UNCOVERED_PAGES,
    count,
    pageNames: ids.slice(0, SUGGESTION_NAMES_MAX).map((id) => names.get(id)!),
    promptNames: ids.slice(0, SUGGESTION_PROMPT_NAMES_MAX).map((id) => names.get(id)!),
    ...(goal ? { goal } : {}),
  };
}

export async function dismissSuggestion(viewer: Viewer, deps: ViewerDeps): Promise<boolean> {
  const stored = await deps.store.get(UNCOVERED_PAGES);
  if (!stored) return false;
  const { ids } = await viewerPages(viewer, stored, deps);
  if (ids.length === 0) return false;
  const others = stored.dismissedBy.filter((d) => d.userId !== viewer.userId);
  await deps.store.setDismissed(UNCOVERED_PAGES, [...others, { userId: viewer.userId, pageIds: ids }]);
  return true;
}
