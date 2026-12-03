import { describe, it, expect } from 'vitest';
import { PrismaPageTemplateRepository } from './page-template-repository';

interface TRow {
  id: string;
  scope: string;
  name: string;
  pageType: string;
  defaultSlug: string | null;
  sourcePageId: string | null;
  createdById: string | null;
  body: unknown;
  createdAt: Date;
}

function makeDb(rows: TRow[] = [], users: Array<{ id: string; name: string | null; email: string }> = []) {
  const calls: Record<string, unknown[]> = { create: [], findMany: [], deleteMany: [] };
  const matches = (r: TRow, where: Record<string, unknown> = {}) =>
    Object.entries(where).every(([k, v]) => (r as unknown as Record<string, unknown>)[k] === v);
  const db = {
    template: {
      count: async ({ where }: { where: Record<string, unknown> }) => rows.filter((r) => matches(r, where)).length,
      create: async ({ data }: { data: Omit<TRow, 'id' | 'createdAt'> }) => {
        calls.create.push(data);
        const row = { id: `t${rows.length + 1}`, createdAt: new Date('2026-11-27T00:00:00Z'), ...data } as TRow;
        rows.push(row);
        return row;
      },
      findMany: async (args: { where: Record<string, unknown>; orderBy: unknown }) => {
        calls.findMany.push(args);
        return rows.filter((r) => matches(r, args.where));
      },
      findFirst: async ({ where }: { where: Record<string, unknown> }) => rows.find((r) => matches(r, where)) ?? null,
      deleteMany: async ({ where }: { where: Record<string, unknown> }) => {
        calls.deleteMany.push(where);
        const before = rows.length;
        for (let i = rows.length - 1; i >= 0; i--) if (matches(rows[i], where)) rows.splice(i, 1);
        return { count: before - rows.length };
      },
    },
    user: {
      findMany: async ({ where }: { where: { id: { in: string[] } } }) => users.filter((u) => where.id.in.includes(u.id)),
    },
  };
  return { repo: new PrismaPageTemplateRepository(db as never), calls, rows };
}

const body = { draftData: { d: 1 }, settings: null, meta: { title: 'X' }, planContent: null };

describe('PrismaPageTemplateRepository', () => {
  it('create writes scope page and the new columns', async () => {
    const { repo, calls } = makeDb();
    const s = await repo.create({
      name: 'X',
      pageType: 'CHECKOUT',
      defaultSlug: 'checkout',
      sourcePageId: 'p1',
      createdById: 'u1',
      body,
    });
    expect(calls.create[0]).toEqual({
      scope: 'page',
      name: 'X',
      pageType: 'CHECKOUT',
      defaultSlug: 'checkout',
      sourcePageId: 'p1',
      createdById: 'u1',
      body,
    });
    expect(s).toMatchObject({ id: 't1', name: 'X', pageType: 'CHECKOUT', defaultSlug: 'checkout' });
  });

  it('list filters scope page, orders newest first and maps createdBy', async () => {
    const base = { pageType: 'CHECKOUT', defaultSlug: null, sourcePageId: null, body, createdAt: new Date() };
    const { repo, calls } = makeDb(
      [
        { id: 'a', scope: 'page', name: 'A', createdById: 'u1', ...base },
        { id: 'b', scope: 'page', name: 'B', createdById: 'u2', ...base },
        { id: 'c', scope: 'page', name: 'C', createdById: null, ...base },
        { id: 'd', scope: 'funnel', name: 'D', createdById: null, ...base },
      ],
      [
        { id: 'u1', name: 'Alice', email: 'a@x.com' },
        { id: 'u2', name: null, email: 'b@x.com' },
      ],
    );
    const list = await repo.list();
    expect(calls.findMany[0]).toMatchObject({ where: { scope: 'page' }, orderBy: { createdAt: 'desc' } });
    expect(list.map((t) => [t.id, t.createdBy])).toEqual([
      ['a', 'Alice'],
      ['b', 'b@x.com'],
      ['c', null],
    ]);
  });

  it('find and delete miss ids the scoped client does not return', async () => {
    const { repo } = makeDb();
    expect(await repo.find('other-tenant')).toBeNull();
    expect(await repo.delete('other-tenant')).toBe(false);
  });

  it('find returns the body and count counts page templates', async () => {
    const { repo } = makeDb([
      { id: 'a', scope: 'page', name: 'A', pageType: 'CUSTOM', defaultSlug: null, sourcePageId: null, createdById: null, body, createdAt: new Date() },
    ]);
    expect((await repo.find('a'))?.body).toEqual(body);
    expect(await repo.count()).toBe(1);
    expect(await repo.delete('a')).toBe(true);
  });
});
