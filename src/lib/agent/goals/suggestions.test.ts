import { describe, expect, it, vi } from 'vitest';
import type { VisibleFunnels } from '@/lib/plugins/types';
import type { WatchView } from '../watches/types';
import type { LivePage } from './coverage';
import type { GoalView } from './repository';
import {
  dismissSuggestion,
  refreshUncoveredPages,
  SUGGESTION_PAGE_IDS_MAX,
  SuggestionRepository,
  suggestionFor,
  UNCOVERED_PAGES,
  type StoredSuggestion,
  type SuggestionStore,
  type UncoveredPagesData,
  type ViewerDeps,
} from './suggestions';

function memoryStore(initial: StoredSuggestion | null = null) {
  let row = initial;
  const store: SuggestionStore & { row: () => StoredSuggestion | null } = {
    row: () => row,
    get: vi.fn(async () => row),
    put: vi.fn(async (_kind: string, data: UncoveredPagesData) => {
      row = { data, dismissedBy: row?.dismissedBy ?? [] };
    }),
    remove: vi.fn(async () => {
      row = null;
    }),
    setDismissed: vi.fn(async (_kind: string, dismissedBy) => {
      if (row) row = { ...row, dismissedBy };
    }),
  };
  return store;
}

const live = (pageId: string, funnelIds: string[] = []): LivePage => ({ pageId, name: `Page ${pageId}`, funnelIds, hosts: ['shop.example.com'] });
const guard = (args: Record<string, unknown> = {}, state: WatchView['state'] = 'ok', ownerId = 'u1') => ({
  state,
  ownerId,
  spec: { forEach: { tool: 'list_live_pages', args, key: 'pageId' } } as any,
});

describe('refreshUncoveredPages', () => {
  const deps = (store: SuggestionStore, over: Record<string, unknown> = {}) => ({
    store,
    day: async () => '2026-12-03',
    claimDay: vi.fn(async () => true),
    livePages: vi.fn(async () => [live('p1', ['f1']), live('p2', ['f2']), live('p3')]),
    watches: vi.fn(async () => [guard({ funnelId: 'f1' })]),
    visibleFor: vi.fn(async (): Promise<VisibleFunnels> => ({ all: true })),
    ...over,
  });

  it('stores the uncovered live pages, newest traffic first, with the site day', async () => {
    const store = memoryStore();
    const d = deps(store);
    expect(await refreshUncoveredPages(d)).toEqual({ ran: true, count: 2 });
    expect(store.row()!.data).toEqual({ pageIds: ['p2', 'p3'], count: 2, day: '2026-12-03' });
    expect(d.claimDay).toHaveBeenCalledWith('2026-12-03');
  });

  it('runs once per site day: a row from today skips without reading pages', async () => {
    const store = memoryStore({ data: { pageIds: ['p9'], count: 1, day: '2026-12-03' }, dismissedBy: [] });
    const d = deps(store);
    expect(await refreshUncoveredPages(d)).toEqual({ ran: false, count: 0 });
    expect(d.livePages).not.toHaveBeenCalled();
    expect(d.claimDay).not.toHaveBeenCalled();
  });

  it('a day already claimed (no row because nothing was uncovered, or another tick) skips', async () => {
    const store = memoryStore();
    const d = deps(store, { claimDay: vi.fn(async () => false) });
    expect(await refreshUncoveredPages(d)).toEqual({ ran: false, count: 0 });
    expect(d.livePages).not.toHaveBeenCalled();
  });

  it('recomputes on a new day and keeps dismissals', async () => {
    const store = memoryStore({ data: { pageIds: ['p9'], count: 1, day: '2026-12-02' }, dismissedBy: [{ userId: 'u1', pageIds: ['p9'] }] });
    await refreshUncoveredPages(deps(store));
    expect(store.row()).toEqual({ data: { pageIds: ['p2', 'p3'], count: 2, day: '2026-12-03' }, dismissedBy: [{ userId: 'u1', pageIds: ['p9'] }] });
  });

  it('deletes the row when every live page is covered', async () => {
    const store = memoryStore({ data: { pageIds: ['p9'], count: 1, day: '2026-12-02' }, dismissedBy: [] });
    expect(await refreshUncoveredPages(deps(store, { watches: async () => [guard()] }))).toEqual({ ran: true, count: 0 });
    expect(store.row()).toBeNull();
  });

  it('a guard covers only what its owner can see', async () => {
    const store = memoryStore();
    const d = deps(store, {
      watches: async () => [guard({}, 'ok', 'restricted')],
      visibleFor: vi.fn(async (): Promise<VisibleFunnels> => ({ all: false, funnelIds: ['f2'] })),
    });
    expect(await refreshUncoveredPages(d)).toEqual({ ran: true, count: 2 });
    expect(store.row()!.data.pageIds).toEqual(['p1', 'p3']);
    expect(d.visibleFor).toHaveBeenCalledWith('restricted');
  });

  it('caps the stored ids and keeps the full count', async () => {
    const store = memoryStore();
    const many = Array.from({ length: SUGGESTION_PAGE_IDS_MAX + 5 }, (_, i) => live(`p${i}`));
    await refreshUncoveredPages(deps(store, { livePages: async () => many, watches: async () => [] }));
    expect(SUGGESTION_PAGE_IDS_MAX).toBe(200);
    expect(store.row()!.data.pageIds).toHaveLength(200);
    expect(store.row()!.data.count).toBe(205);
  });
});

const goal = (over: Partial<GoalView> = {}): GoalView => ({
  id: 'g1',
  ownerId: 'u1',
  conversationId: 'c1',
  text: 'Keep my landing pages healthy',
  status: 'active',
  reviewDueAt: null,
  reviewReason: null,
  lastReviewAt: null,
  lastReviewNote: null,
  reviewState: 'ok',
  createdAt: '2026-12-01T00:00:00.000Z',
  ...over,
});

function viewerDeps(store: SuggestionStore, over: Partial<ViewerDeps> = {}): ViewerDeps {
  const names = new Map(Array.from({ length: 30 }, (_, i) => [`p${i}`, `Page ${i}`]));
  return {
    store,
    funnels: async () => [
      { id: 'f1', steps: [{ stepSlug: 'lp', pageId: 'p1' }, { stepSlug: 'co', pageId: 'p2' }] },
      { id: 'f2', steps: [{ stepSlug: 'lp', pageId: 'p3' }] },
    ],
    pageNames: async (ids) => new Map(ids.filter((id) => names.has(id)).map((id) => [id, names.get(id)!])),
    goals: async () => [],
    goalWatches: async () => [],
    ...over,
  };
}

const ALL: VisibleFunnels = { all: true };
const ONLY_F1: VisibleFunnels = { all: false, funnelIds: ['f1'] };

describe('suggestionFor', () => {
  const stored = (pageIds: string[], count = pageIds.length, dismissedBy: StoredSuggestion['dismissedBy'] = []): StoredSuggestion => ({
    data: { pageIds, count, day: '2026-12-03' },
    dismissedBy,
  });

  it('returns nothing without a stored suggestion', async () => {
    expect(await suggestionFor({ userId: 'u1', visible: ALL }, viewerDeps(memoryStore()))).toBeNull();
  });

  it('shows every page and the full count to a user who sees all funnels, pages without a funnel included', async () => {
    const s = await suggestionFor({ userId: 'u1', visible: ALL }, viewerDeps(memoryStore(stored(['p1', 'p3', 'p4'], 250))));
    expect(s).toMatchObject({ kind: UNCOVERED_PAGES, count: 250, pageNames: ['Page 1', 'Page 3', 'Page 4'] });
    expect(s!.goal).toBeUndefined();
  });

  it('a funnel-restricted user counts only pages in funnels they can see (Review Focus 5)', async () => {
    const s = await suggestionFor({ userId: 'u2', visible: ONLY_F1 }, viewerDeps(memoryStore(stored(['p1', 'p3', 'p4', 'p2'], 250))));
    expect(s).toMatchObject({ count: 2, pageNames: ['Page 1', 'Page 2'] });
  });

  it('is omitted when no page is left for the user', async () => {
    expect(await suggestionFor({ userId: 'u2', visible: ONLY_F1 }, viewerDeps(memoryStore(stored(['p3', 'p4']))))).toBeNull();
    expect(await suggestionFor({ userId: 'u2', visible: { all: false, funnelIds: [] } }, viewerDeps(memoryStore(stored(['p1']))))).toBeNull();
  });

  it('drops pages that no longer exist', async () => {
    const s = await suggestionFor({ userId: 'u1', visible: ALL }, viewerDeps(memoryStore(stored(['p1', 'gone'], 2))));
    expect(s).toMatchObject({ count: 1, pageNames: ['Page 1'] });
  });

  it('names at most 5 pages, and up to 20 for the chat message', async () => {
    const ids = Array.from({ length: 25 }, (_, i) => `p${i}`);
    const s = await suggestionFor({ userId: 'u1', visible: ALL }, viewerDeps(memoryStore(stored(ids))));
    expect(s!.pageNames).toEqual(['Page 0', 'Page 1', 'Page 2', 'Page 3', 'Page 4']);
    expect(s!.promptNames).toHaveLength(20);
    expect(s!.count).toBe(25);
  });

  it("offers the user's first active goal that has a collection watch and a conversation", async () => {
    const goals = vi.fn(async () => [
      goal({ id: 'g3', text: 'Newest', createdAt: '2026-12-03T00:00:00.000Z' }),
      goal({ id: 'g2', text: 'No conversation', conversationId: null, createdAt: '2026-11-01T00:00:00.000Z' }),
      goal({ id: 'g1', text: 'Oldest', createdAt: '2026-11-02T00:00:00.000Z' }),
      goal({ id: 'g0', text: 'Paused', status: 'paused', createdAt: '2026-10-01T00:00:00.000Z' }),
    ]);
    const goalWatches = vi.fn(async () => [
      { goalId: 'g3', spec: { forEach: { tool: 'list_live_links', args: {}, key: 'key' } } as any },
      { goalId: 'g2', spec: { forEach: { tool: 'list_live_pages', args: {}, key: 'pageId' } } as any },
      { goalId: 'g1', spec: { forEach: { tool: 'list_live_pages', args: {}, key: 'pageId' } } as any },
      { goalId: 'g0', spec: { forEach: { tool: 'list_live_pages', args: {}, key: 'pageId' } } as any },
    ]);
    const s = await suggestionFor({ userId: 'u1', visible: ALL }, viewerDeps(memoryStore(stored(['p1'])), { goals, goalWatches }));
    expect(goals).toHaveBeenCalledWith('u1');
    expect(s!.goal).toEqual({ id: 'g1', text: 'Oldest', conversationId: 'c1' });
  });

  it('ignores goals without a collection watch', async () => {
    const s = await suggestionFor(
      { userId: 'u1', visible: ALL },
      viewerDeps(memoryStore(stored(['p1'])), { goals: async () => [goal()], goalWatches: async () => [{ goalId: 'g1', spec: { observe: [] } as any }] }),
    );
    expect(s!.goal).toBeUndefined();
  });
});

describe('dismissSuggestion', () => {
  it('hides the suggestion for that user until a new page appears', async () => {
    const store = memoryStore({ data: { pageIds: ['p1', 'p3'], count: 2, day: '2026-12-03' }, dismissedBy: [{ userId: 'u9', pageIds: ['p7'] }] });
    const deps = viewerDeps(store);
    expect(await dismissSuggestion({ userId: 'u1', visible: ALL }, deps)).toBe(true);
    expect(store.row()!.dismissedBy).toEqual([{ userId: 'u9', pageIds: ['p7'] }, { userId: 'u1', pageIds: ['p1', 'p3'] }]);
    expect(await suggestionFor({ userId: 'u1', visible: ALL }, deps)).toBeNull();
    expect(await suggestionFor({ userId: 'u2', visible: ALL }, deps)).not.toBeNull();

    await store.put(UNCOVERED_PAGES, { pageIds: ['p3'], count: 1, day: '2026-12-04' });
    expect(await suggestionFor({ userId: 'u1', visible: ALL }, deps)).toBeNull();

    await store.put(UNCOVERED_PAGES, { pageIds: ['p3', 'p4'], count: 2, day: '2026-12-05' });
    expect(await suggestionFor({ userId: 'u1', visible: ALL }, deps)).toMatchObject({ count: 2, pageNames: ['Page 3', 'Page 4'] });
  });

  it("stores only the pages the user sees, and replaces the user's earlier dismissal", async () => {
    const store = memoryStore({ data: { pageIds: ['p1', 'p3'], count: 2, day: '2026-12-03' }, dismissedBy: [{ userId: 'u2', pageIds: ['p0'] }] });
    await dismissSuggestion({ userId: 'u2', visible: ONLY_F1 }, viewerDeps(store));
    expect(store.row()!.dismissedBy).toEqual([{ userId: 'u2', pageIds: ['p1'] }]);
  });

  it('does nothing without a suggestion', async () => {
    const store = memoryStore();
    expect(await dismissSuggestion({ userId: 'u1', visible: ALL }, viewerDeps(store))).toBe(false);
    expect(store.setDismissed).not.toHaveBeenCalled();
  });
});

describe('SuggestionRepository', () => {
  function fakeDb() {
    const rows: any[] = [];
    return {
      rows,
      agentSuggestion: {
        findFirst: vi.fn(async ({ where }: any) => rows.find((r) => r.kind === where.kind) ?? null),
        upsert: vi.fn(async ({ where, create, update }: any) => {
          const row = rows.find((r) => r.tenantId === where.tenantId_kind.tenantId && r.kind === where.tenantId_kind.kind);
          if (row) Object.assign(row, update);
          else rows.push({ dismissedBy: [], ...create });
        }),
        deleteMany: vi.fn(async ({ where }: any) => {
          const i = rows.findIndex((r) => r.kind === where.kind);
          if (i >= 0) rows.splice(i, 1);
        }),
        updateMany: vi.fn(async ({ where, data }: any) => {
          for (const r of rows.filter((x) => x.kind === where.kind)) Object.assign(r, data);
        }),
      },
    };
  }

  it('upserts by tenant and kind, keeps dismissals, reads and deletes', async () => {
    const db = fakeDb();
    const repo = new SuggestionRepository(db, 't1');
    await repo.put(UNCOVERED_PAGES, { pageIds: ['p1'], count: 1, day: '2026-12-03' });
    expect(db.rows[0]).toMatchObject({ tenantId: 't1', kind: UNCOVERED_PAGES, data: { pageIds: ['p1'], count: 1, day: '2026-12-03' } });
    await repo.setDismissed(UNCOVERED_PAGES, [{ userId: 'u1', pageIds: ['p1'] }]);
    await repo.put(UNCOVERED_PAGES, { pageIds: ['p2'], count: 1, day: '2026-12-04' });
    expect(db.agentSuggestion.upsert.mock.calls[1][0].update).toEqual({ data: { pageIds: ['p2'], count: 1, day: '2026-12-04' } });
    expect(await repo.get(UNCOVERED_PAGES)).toEqual({ data: { pageIds: ['p2'], count: 1, day: '2026-12-04' }, dismissedBy: [{ userId: 'u1', pageIds: ['p1'] }] });
    await repo.remove(UNCOVERED_PAGES);
    expect(await repo.get(UNCOVERED_PAGES)).toBeNull();
  });

  it('reads malformed rows defensively', async () => {
    const db = fakeDb();
    db.rows.push({ tenantId: 't1', kind: UNCOVERED_PAGES, data: { pageIds: 'x' }, dismissedBy: 'bad' });
    expect(await new SuggestionRepository(db, 't1').get(UNCOVERED_PAGES)).toEqual({ data: { pageIds: [], count: 0, day: '' }, dismissedBy: [] });
  });
});
