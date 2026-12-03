import { describe, it, expect } from 'vitest';
import { MemoryRepository, PERSONAL_CORE_MAX, STORE_CORE_MAX } from './repository';

type Row = Record<string, any>;
const T0 = new Date('2026-12-03T10:00:00Z');

function table(prefix: string, rows: Row[]) {
  let n = 0;
  const hit = (r: Row, where: Row = {}) => Object.entries(where).every(([k, v]) => r[k] === v);
  return {
    rows,
    create: async ({ data }: any) => {
      const row = { id: `${prefix}${++n}`, createdAt: new Date(T0.getTime() + n), updatedAt: T0, ...data };
      rows.push(row);
      return { ...row };
    },
    findFirst: async ({ where }: any = {}) => {
      const r = rows.find((x) => hit(x, where));
      return r ? { ...r } : null;
    },
    findMany: async ({ where, take }: any = {}) =>
      rows.filter((x) => hit(x, where)).sort((a, b) => +b.createdAt - +a.createdAt).slice(0, take).map((r) => ({ ...r })),
    update: async ({ where, data }: any) => {
      const r = rows.find((x) => x.id === where.id)!;
      Object.assign(r, data, { updatedAt: T0 });
      return { ...r };
    },
    updateMany: async ({ where, data }: any) => {
      const hits = rows.filter((x) => hit(x, where));
      for (const r of hits) Object.assign(r, data, { updatedAt: T0 });
      return { count: hits.length };
    },
    createMany: async ({ data, skipDuplicates }: any) => {
      let count = 0;
      for (const d of data) {
        if (skipDuplicates && rows.some((x) => x.ownerKey === d.ownerKey)) continue;
        rows.push({ id: `${prefix}${++n}`, createdAt: new Date(T0.getTime() + n), updatedAt: T0, ...d });
        count++;
      }
      return { count };
    },
  };
}

function makeDb() {
  const memory: Row[] = [];
  const revisions: Row[] = [];
  const db: any = { agentMemory: table('m', memory), agentMemoryRevision: table('r', revisions) };
  db.$transaction = async (fn: (tx: any) => Promise<unknown>) => fn(db);
  return { db, memory, revisions };
}

const person = { kind: 'person' as const, userId: 'u1' };

describe('MemoryRepository core', () => {
  it('reads an empty core before anything is written', async () => {
    const repo = new MemoryRepository(makeDb().db);
    expect(await repo.readCore('store')).toEqual({ text: '', updatedAt: null, updatedBy: null });
  });

  it('writes the core and keeps every revision chained, so a concurrent write is never lost', async () => {
    const { db, revisions } = makeDb();
    const repo = new MemoryRepository(db);
    await repo.writeCore('store', 'Reports in USD.', person);
    await repo.writeCore('store', 'Reports in EUR.', { kind: 'person', userId: 'u2', reason: 'changed' });
    expect((await repo.readCore('store')).text).toBe('Reports in EUR.');
    expect(revisions.map((r) => [r.target, r.before, r.after, r.authorId])).toEqual([
      ['core:store', null, 'Reports in USD.', 'u1'],
      ['core:store', 'Reports in USD.', 'Reports in EUR.', 'u2'],
    ]);
  });

  it('two writers at once: both revisions exist and chain, nothing is silently overwritten', async () => {
    const { db, memory, revisions } = makeDb();
    const repo = new MemoryRepository(db);
    await repo.writeCore('store', 'Base.', person);
    await Promise.all([
      repo.writeCore('store', 'From A.', { kind: 'person', userId: 'a' }),
      repo.writeCore('store', 'From B.', { kind: 'person', userId: 'b' }),
    ]);
    const chain = revisions.slice(1).map((r) => [r.before, r.after]);
    expect(chain).toHaveLength(2);
    expect(chain[0][0]).toBe('Base.');
    expect(chain[1][0]).toBe(chain[0][1]);
    expect(memory[0].text).toBe(chain[1][1]);
  });

  it('two first writes on an empty store make one row and two chained revisions', async () => {
    const { db, memory, revisions } = makeDb();
    const repo = new MemoryRepository(db);
    await Promise.all([
      repo.writeCore('store', 'From A.', { kind: 'person', userId: 'a' }),
      repo.writeCore('store', 'From B.', { kind: 'person', userId: 'b' }),
    ]);
    expect(memory).toHaveLength(1);
    expect(revisions.map((r) => r.before)).toEqual([null, revisions[0].after]);
  });

  it('keeps store and personal cores apart', async () => {
    const repo = new MemoryRepository(makeDb().db);
    await repo.writeCore('store', 'Shared.', person);
    await repo.writeCore('u1', 'Short answers.', person);
    expect((await repo.readCore('u1')).text).toBe('Short answers.');
    expect((await repo.readCore('u2')).text).toBe('');
  });

  it('refuses text over the limit', async () => {
    const repo = new MemoryRepository(makeDb().db);
    await expect(repo.writeCore('store', 'x'.repeat(STORE_CORE_MAX + 1), person)).rejects.toThrow(`Store memory is limited to ${STORE_CORE_MAX} characters.`);
    await expect(repo.writeCore('u1', 'x'.repeat(PERSONAL_CORE_MAX + 1), person)).rejects.toThrow(`Personal memory is limited to ${PERSONAL_CORE_MAX} characters.`);
    expect(STORE_CORE_MAX).toBe(3000);
    expect(PERSONAL_CORE_MAX).toBe(1500);
  });

  it('restores a revision as a new revision', async () => {
    const { db } = makeDb();
    const repo = new MemoryRepository(db);
    await repo.writeCore('store', 'A', person);
    await repo.writeCore('store', 'B', person);
    const [latest] = await repo.listRevisions('core:store');
    await repo.restoreRevision(latest!.id, person);
    expect((await repo.readCore('store')).text).toBe('A');
    const list = await repo.listRevisions('core:store');
    expect(list[0]).toMatchObject({ before: 'B', after: 'A', reason: `Restored revision ${latest!.id}` });
  });
});
