import { describe, it, expect, vi } from 'vitest';
import { makeMemoryDb } from './memory.fixtures';
import { MemoryRepository, PERSONAL_CORE_MAX, STORE_CORE_MAX } from './repository';
import { NoteRepository, type NoteScope, type NoteView } from './notes';
import { ARCHIVE_UNREAD_DAYS, COMPACT_MAX_MODEL_CALLS, PURGE_ARCHIVED_DAYS, runDailyCompaction, runMemoryCompaction, type CompactionDeps } from './compact';

const NOW = new Date('2026-12-03T12:00:00Z');
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000);
const person = { kind: 'person' as const, userId: 'u1', reason: 'typed' };

function setup(overrides: Partial<CompactionDeps> = {}) {
  const db = makeMemoryDb();
  const memory = new MemoryRepository(db);
  const notes = new NoteRepository(db);
  const deps: CompactionDeps = {
    db,
    now: NOW,
    rewrite: vi.fn(async (text: string) => text.slice(0, Math.floor(text.length / 2))),
    merge: vi.fn(async (list: NoteView[]) => ({ title: list[0]!.title, summary: 'merged', body: list.map((n) => n.body).join('\n') })),
    targetExists: vi.fn(async () => true),
    deletedIds: vi.fn(async () => new Set<string>()),
    ...overrides,
  };
  const note = async (title: string, scope: NoteScope = { type: 'store' }, body = 'body') =>
    notes.create({ title, summary: 's', body, scope, source: 'person' }, person);
  return { db, memory, notes, deps, note };
}

describe('core memory rewrite', () => {
  it('rewrites a core over 80% of its limit, recorded as compaction', async () => {
    const { memory, deps } = setup();
    await memory.writeCore('store', 'a'.repeat(Math.ceil(STORE_CORE_MAX * 0.8) + 1), person);
    await memory.writeCore('u1', 'short', person);
    const res = await runMemoryCompaction(deps);
    expect(res.rewritten).toBe(1);
    expect((await memory.readCore('store')).text.length).toBeLessThan(STORE_CORE_MAX * 0.8);
    expect((await memory.listRevisions('core:store'))[0]).toMatchObject({ reason: 'compaction', authorKind: 'assistant' });
    expect((await memory.readCore('u1')).text).toBe('short');
  });

  it('rewrites a core edited 5 times since the last compaction', async () => {
    const { memory, deps } = setup();
    for (let i = 1; i <= 5; i++) await memory.writeCore('u1', `rule ${i} `.repeat(4), person);
    expect((await runMemoryCompaction(deps)).rewritten).toBe(1);
    // The compaction revision resets the count.
    expect((await runMemoryCompaction(deps)).rewritten).toBe(0);
    expect(PERSONAL_CORE_MAX).toBe(1500);
  });

  it('rejects a rewrite that is not shorter, or empty, and keeps going when the model fails', async () => {
    for (const rewrite of [async (t: string) => `${t} and more`, async () => '   ', async () => Promise.reject(new Error('down'))]) {
      const { memory, deps } = setup({ rewrite: vi.fn(rewrite) });
      const text = 'b'.repeat(STORE_CORE_MAX - 10);
      await memory.writeCore('store', text, person);
      expect((await runMemoryCompaction(deps)).rewritten).toBe(0);
      expect((await memory.readCore('store')).text).toBe(text);
    }
  });
});

describe('compaction bounds', () => {
  it('a rejected rewrite is not sent to the model again until someone edits the core', async () => {
    const rewrite = vi.fn(async (t: string) => `${t} and more`);
    const { memory, deps } = setup({ rewrite });
    await memory.writeCore('store', 'b'.repeat(STORE_CORE_MAX - 10), person);
    await runMemoryCompaction(deps);
    await runMemoryCompaction(deps);
    expect(rewrite).toHaveBeenCalledTimes(1);
    await memory.writeCore('store', 'c'.repeat(STORE_CORE_MAX - 10), person);
    await runMemoryCompaction(deps);
    expect(rewrite).toHaveBeenCalledTimes(2);
  });

  it('without a model, notes of deleted targets are still archived and old archives purged', async () => {
    const { memory, notes, deps, note } = setup({ rewrite: null, merge: null, targetExists: vi.fn(async (s: NoteScope) => !('id' in s && s.id === 'fGone')) });
    await memory.writeCore('store', 'a'.repeat(STORE_CORE_MAX - 1), person);
    const gone = await note('Old funnel', { type: 'funnel', id: 'fGone' });
    await note('Dup', { type: 'store' });
    await note('Dup', { type: 'store' });
    const res = await runMemoryCompaction(deps);
    expect(res).toMatchObject({ rewritten: 0, archived: 1, merged: 0 });
    expect((await notes.get(gone.id))!.archivedAt).not.toBeNull();
  });

  it(`stops calling the model at the deadline and after ${COMPACT_MAX_MODEL_CALLS} calls, while note upkeep still runs`, async () => {
    const late = setup({ deadline: NOW.getTime() - 1, targetExists: vi.fn(async (s: NoteScope) => !('id' in s && s.id === 'fGone')) });
    await late.memory.writeCore('store', 'a'.repeat(STORE_CORE_MAX - 1), person);
    const gone = await late.note('Old funnel', { type: 'funnel', id: 'fGone' });
    expect(await runMemoryCompaction({ ...late.deps, deadline: 0 })).toMatchObject({ rewritten: 0, archived: 1 });
    expect(late.deps.rewrite).not.toHaveBeenCalled();
    expect((await late.notes.get(gone.id))!.archivedAt).not.toBeNull();

    const many = setup();
    for (let i = 0; i < COMPACT_MAX_MODEL_CALLS + 5; i++) await many.memory.writeCore(`u${i}`, 'p'.repeat(PERSONAL_CORE_MAX - 1), person);
    await runMemoryCompaction(many.deps);
    expect(many.deps.rewrite).toHaveBeenCalledTimes(COMPACT_MAX_MODEL_CALLS);
  });
});

describe('notes upkeep', () => {
  it("archives a note whose funnel is gone and marks a note naming a deleted page stale", async () => {
    const { notes, deps, note } = setup({
      targetExists: vi.fn(async (scope: NoteScope) => !(scope.type === 'funnel' && scope.id === 'fGone')),
      deletedIds: vi.fn(async (ids: string[]) => new Set(ids.filter((id) => id === 'cpagegone00000000000000000'))),
    });
    const gone = await note('Old funnel', { type: 'funnel', id: 'fGone' });
    const kept = await note('Live funnel', { type: 'funnel', id: 'fLive' });
    const naming = await note('Links', { type: 'store' }, 'See page cpagegone00000000000000000 and cpagelive00000000000000000.');
    // An id that is not known to have been deleted (an order, a product) never makes a note stale.
    const other = await note('Orders', { type: 'store' }, 'Order cmorder000000000000000001 was the test.');
    const res = await runMemoryCompaction(deps);
    expect(res).toMatchObject({ archived: 1, stale: 1 });
    expect((await notes.get(gone.id))!.archivedAt).not.toBeNull();
    expect((await notes.get(kept.id))!.archivedAt).toBeNull();
    expect(await notes.get(naming.id)).toMatchObject({ stale: true, staleReason: 'Names cpagegone00000000000000000, which no longer exists.' });
    expect((await notes.get(other.id))!.stale).toBe(false);
    // Already stale: not marked again.
    expect((await runMemoryCompaction(deps)).stale).toBe(0);
  });

  it(`archives store notes unread for ${ARCHIVE_UNREAD_DAYS} days and purges notes archived ${PURGE_ARCHIVED_DAYS} days ago`, async () => {
    const { db, notes, deps, note } = setup();
    const old = await note('Old');
    const read = await note('Read lately');
    const scoped = await note('Scoped', { type: 'goal', id: 'g1' });
    const purged = await note('Purged');
    for (const n of [old, read, scoped]) Object.assign(db.agentNote.rows.find((r: any) => r.id === n.id), { updatedAt: daysAgo(100) });
    Object.assign(db.agentNote.rows.find((r: any) => r.id === read.id), { lastReadAt: daysAgo(10) });
    Object.assign(db.agentNote.rows.find((r: any) => r.id === purged.id), { archivedAt: daysAgo(PURGE_ARCHIVED_DAYS + 1) });
    const res = await runMemoryCompaction(deps);
    expect(res).toMatchObject({ archived: 1, purged: 1 });
    expect((await notes.get(old.id))!.archivedAt).not.toBeNull();
    expect((await notes.get(read.id))!.archivedAt).toBeNull();
    expect((await notes.get(scoped.id))!.archivedAt).toBeNull();
    expect(await notes.get(purged.id)).toBeNull();
    expect(db.agentMemoryRevision.rows.some((r: any) => r.target === `note:${purged.id}`)).toBe(false);
  });

  it('merges store notes with the same title into the newest and archives the rest', async () => {
    const { notes, deps, note } = setup();
    const first = await note('Refund policy for EU customers', { type: 'store' }, 'one');
    const second = await note('refund policy for EU customers ', { type: 'store' }, 'two');
    const other = await note('Shipping');
    const res = await runMemoryCompaction(deps);
    expect(res.merged).toBe(1);
    expect(await notes.get(second.id)).toMatchObject({ archivedAt: null, summary: 'merged' });
    expect((await notes.get(second.id))!.body).toContain('one');
    expect((await notes.get(first.id))!.archivedAt).not.toBeNull();
    expect((await notes.get(other.id))!.archivedAt).toBeNull();
    const reasons = (await new MemoryRepository(deps.db).listRevisions(`note:${first.id}`)).map((r) => r.reason);
    expect(reasons).toContain(`merged into ${second.id}`);
  });
});

describe('runDailyCompaction', () => {
  it('runs once per day per store', async () => {
    const claimed = new Set<string>();
    const claimDay = vi.fn(async (day: string) => (claimed.has(day) ? false : (claimed.add(day), true)));
    const compact = vi.fn(async () => ({ rewritten: 0, archived: 0, stale: 0, merged: 0, purged: 0 }));
    expect(await runDailyCompaction({ day: '2026-12-03', claimDay, compact })).toBe(true);
    expect(await runDailyCompaction({ day: '2026-12-03', claimDay, compact })).toBe(false);
    expect(await runDailyCompaction({ day: '2026-12-04', claimDay, compact })).toBe(true);
    expect(compact).toHaveBeenCalledTimes(2);
  });
});
