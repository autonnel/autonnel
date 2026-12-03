import { describe, it, expect } from 'vitest';
import { PermissionSet } from '@/modules/shared-kernel/permission-set';
import { toFeatureKey } from '@/modules/shared-kernel/feature-key';
import { canSeeNote, NoteRepository, NOTE_BODY_MAX_BYTES, type NoteView, type NoteViewer } from './notes';

type Row = Record<string, any>;

function fakeDb() {
  const notes: Row[] = [];
  const revisions: Row[] = [];
  let n = 0;
  const hit = (r: Row, where: Row = {}) =>
    Object.entries(where).every(([k, v]) => {
      if (v && typeof v === 'object' && 'not' in v) return (r[k] ?? null) !== v.not;
      if (v instanceof Date) return r[k] instanceof Date && +r[k] === +v;
      return (r[k] ?? null) === v;
    });
  const db: any = {
    agentNote: {
      create: async ({ data }: any) => {
        const row = { id: `n${++n}`, stale: false, staleReason: null, archivedAt: null, lastReadAt: null, updatedAt: new Date(1000 + n), createdAt: new Date(), ...data };
        notes.push(row);
        return { ...row };
      },
      update: async ({ where, data }: any) => {
        const row = notes.find((r) => r.id === where.id)!;
        Object.assign(row, { updatedAt: new Date(1000 + ++n) }, data);
        return { ...row };
      },
      updateMany: async ({ where, data }: any) => {
        const rows = notes.filter((r) => hit(r, where));
        for (const row of rows) Object.assign(row, { updatedAt: new Date(1000 + ++n) }, data);
        return { count: rows.length };
      },
      findFirst: async ({ where }: any) => {
        const row = notes.find((r) => hit(r, where));
        return row ? { ...row } : null;
      },
      findMany: async ({ where, take }: any) =>
        notes.filter((r) => hit(r, where)).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, take).map((r) => ({ ...r })),
    },
    agentMemoryRevision: { create: async ({ data }: any) => revisions.push({ id: `r${++n}`, ...data }) },
  };
  db.$transaction = (fn: any) => fn(db);
  return { db, notes, revisions };
}

const author = { kind: 'person' as const, userId: 'u1' };
const input = { title: 'Rovina pages', summary: 'Do not touch them', body: 'Hands off.', scope: { type: 'store' as const }, source: 'person' as const };

describe('NoteRepository', () => {
  it('creates a note and records a revision for it', async () => {
    const { db, revisions } = fakeDb();
    const note = await new NoteRepository(db).create(input, author);
    expect(note).toMatchObject({ title: 'Rovina pages', scope: { type: 'store' }, source: 'person', stale: false, archivedAt: null });
    expect(revisions[0]).toMatchObject({ target: `note:${note.id}`, before: null, authorId: 'u1' });
    expect(JSON.parse(revisions[0].after)).toMatchObject({ title: 'Rovina pages', body: 'Hands off.' });
  });

  it('refuses a title over 80, a summary over 160 and a body over 20 KB', async () => {
    const repo = new NoteRepository(fakeDb().db);
    await expect(repo.create({ ...input, title: 'x'.repeat(81) }, author)).rejects.toThrow('Title is limited to 80 characters.');
    await expect(repo.create({ ...input, summary: 'x'.repeat(161) }, author)).rejects.toThrow('Summary is limited to 160 characters.');
    await expect(repo.create({ ...input, body: 'x'.repeat(NOTE_BODY_MAX_BYTES + 1) }, author)).rejects.toThrow('Note body is limited to 20 KB.');
    expect(NOTE_BODY_MAX_BYTES).toBe(20 * 1024);
  });

  it('updates and archives with revisions, and lists active or archived notes', async () => {
    const { db, revisions } = fakeDb();
    const repo = new NoteRepository(db);
    const a = await repo.create(input, author);
    const b = await repo.create({ ...input, title: 'Main funnel', scope: { type: 'funnel', id: 'f1' } }, author);
    await repo.update(a.id, { body: 'Hands off, always.' }, author);
    await repo.archive(b.id, author);
    expect((await repo.get(a.id))!.body).toBe('Hands off, always.');
    expect((await repo.list({ limit: 10 })).notes.map((x) => x.id)).toEqual([a.id]);
    expect((await repo.list({ archived: true, limit: 10 })).notes.map((x) => x.id)).toEqual([b.id]);
    expect((await repo.list({ scope: { type: 'funnel', id: 'f1' }, archived: true, limit: 10 })).notes).toHaveLength(1);
    expect(revisions).toHaveLength(4);
  });

  it('touchRead sets lastReadAt without a revision', async () => {
    const { db, revisions } = fakeDb();
    const repo = new NoteRepository(db);
    const note = await repo.create(input, author);
    await repo.touchRead(note.id);
    expect((await repo.get(note.id))!.lastReadAt).not.toBeNull();
    expect(revisions).toHaveLength(1);
  });

  it('two edits of one note at once: the revisions chain, the second builds on the first', async () => {
    const { db, revisions } = fakeDb();
    const repo = new NoteRepository(db);
    const note = await repo.create(input, author);
    await Promise.all([
      repo.update(note.id, { body: 'From A.' }, { kind: 'person', userId: 'a' }),
      repo.update(note.id, { summary: 'From B' }, { kind: 'person', userId: 'b' }),
    ]);
    const [first, second] = revisions.slice(1);
    expect(second.before).toBe(first.after);
    const final = (await repo.get(note.id))!;
    expect([final.body, final.summary]).toEqual(['From A.', 'From B']);
  });

  it('touchRead keeps updatedAt: a read is not a change (stale-suggestion base, newest-change order)', async () => {
    const repo = new NoteRepository(fakeDb().db);
    const note = await repo.create(input, author);
    await repo.touchRead(note.id);
    expect((await repo.get(note.id))!.updatedAt).toBe(note.updatedAt);
  });
});

const note = (scope: NoteView['scope']): NoteView => ({
  id: 'n1',
  title: 't',
  summary: 's',
  body: 'b',
  scope,
  source: 'person',
  stale: false,
  staleReason: null,
  archivedAt: null,
  lastReadAt: null,
  updatedAt: '2026-12-03T10:00:00.000Z',
});

function viewer(over: Partial<NoteViewer> = {}, visible: NoteViewer['visible'] = { all: false, funnelIds: ['f1'] }): NoteViewer {
  return {
    principal: { kind: 'user', userId: 'u1', tenantId: 't1', permissions: PermissionSet.of(['AGENT'].map(toFeatureKey)) },
    visible,
    canSeeGoal: async (id) => (id === 'gone' ? null : id === 'g1'),
    canSeeWatch: async (id) => (id === 'gone' ? null : id === 'w1'),
    pageFunnelIds: async (id) => (id === 'gone' ? null : id === 'p1' ? ['f1'] : ['f2']),
    funnelExists: async (id) => id !== 'gone',
    ownsTask: async () => true,
    ...over,
  };
}

describe('canSeeNote', () => {
  it.each([
    ['store', { type: 'store' }, true],
    ['own goal', { type: 'goal', id: 'g1' }, true],
    ["someone else's goal", { type: 'goal', id: 'g2' }, false],
    ['visible watch', { type: 'watch', id: 'w1' }, true],
    ['hidden watch', { type: 'watch', id: 'w2' }, false],
    ['visible funnel', { type: 'funnel', id: 'f1' }, true],
    ['hidden funnel', { type: 'funnel', id: 'f2' }, false],
    ['page in a visible funnel', { type: 'page', id: 'p1' }, true],
    ['page only in a hidden funnel', { type: 'page', id: 'p2' }, false],
    ['deleted goal', { type: 'goal', id: 'gone' }, false],
    ['deleted watch', { type: 'watch', id: 'gone' }, false],
    ['deleted funnel', { type: 'funnel', id: 'gone' }, false],
    ['deleted page', { type: 'page', id: 'gone' }, false],
  ] as const)('%s', async (_label, scope, expected) => {
    expect(await canSeeNote(note(scope as NoteView['scope']), viewer())).toBe(expected);
  });

  it('with all funnels visible, any existing funnel or page note is visible', async () => {
    const all = viewer({}, { all: true });
    expect(await canSeeNote(note({ type: 'funnel', id: 'f2' }), all)).toBe(true);
    expect(await canSeeNote(note({ type: 'page', id: 'p2' }), all)).toBe(true);
    expect(await canSeeNote(note({ type: 'page', id: 'gone' }), all)).toBe(false);
  });
});
