import { beforeEach, describe, expect, it, vi } from 'vitest';
import { pageSchema, tagValueSchema } from './contract-schemas.testkit';

const raw = vi.hoisted(() => ({ calls: [] as Array<{ sql: string; params: unknown[] }>, rows: [] as unknown[] }));
const keys = vi.hoisted(() => ({ rows: [] as Array<{ id: string; normalized: string; multi: boolean }> }));

vi.mock('@/lib/db', () => ({
  getBasePrisma: () => ({
    $queryRawUnsafe: async (sql: string, ...params: unknown[]) => {
      raw.calls.push({ sql, params });
      return raw.rows;
    },
  }),
}));
vi.mock('@/lib/tenant/context', () => ({ getCurrentTenantId: () => 'tenant-1' }));
vi.mock('@/modules/platform/infra/prisma-tenant-extension', () => ({
  getTenantPrisma: () => ({
    tagKey: {
      findFirst: async ({ where }: { where: { normalized: string } }) => keys.rows.find((k) => k.normalized === where.normalized) ?? null,
    },
  }),
}));

import { decodeCursor, encodeCursor, InvalidSyncCursorError } from './cursor';
import { readSyncTagValues, UnknownSyncTagKeyError } from './tag-values';

beforeEach(() => {
  raw.calls = [];
  raw.rows = [];
  keys.rows = [
    { id: 'k-project', normalized: 'project', multi: false },
    { id: 'k-multi', normalized: 'labels', multi: true },
  ];
});

describe('readSyncTagValues', () => {
  it('maps rows to the contract and resumes from the last row', async () => {
    raw.rows = [
      { kind: 'campaign', id: 'c1', value: 'A', conflict: false },
      { kind: 'campaign', id: 'c2', value: 'A', conflict: true },
      { kind: 'funnel', id: 'f1', value: 'B', conflict: false },
    ];
    const page = await readSyncTagValues({ key: 'project', limit: 3 });
    expect(pageSchema(tagValueSchema).safeParse(page).success).toBe(true);
    expect(page.items).toEqual([
      { kind: 'campaign', id: 'c1', value: 'A', conflict: false },
      { kind: 'campaign', id: 'c2', value: null, conflict: true },
      { kind: 'funnel', id: 'f1', value: 'B', conflict: false },
    ]);
    expect(decodeCursor('tag-values', page.nextCursor!)).toEqual(['funnel', 'f1']);
  });

  it('looks the key up without case and scopes the query to the tenant', async () => {
    expect(await readSyncTagValues({ key: ' Project ', limit: 50 })).toEqual({ items: [], nextCursor: null });
    expect(raw.calls[0].params).toEqual(['tenant-1', 'k-project', 50]);
  });

  it('seeks past the cursor', async () => {
    await readSyncTagValues({ key: 'project', limit: 10, cursor: encodeCursor('tag-values', ['campaign', 'c1']) });
    expect(raw.calls[0].params).toEqual(['tenant-1', 'k-project', 'campaign', 'c1', 10]);
    expect(raw.calls[0].sql).toMatch(/\("kind", "id"\) > \(\$3, \$4\)/);
  });

  it.each(['nope', 'labels', ''])('rejects key "%s"', async (key) => {
    await expect(readSyncTagValues({ key, limit: 10 })).rejects.toThrow(UnknownSyncTagKeyError);
    expect(raw.calls).toHaveLength(0);
  });

  it('rejects cursors of other streams and unknown kinds', async () => {
    for (const cursor of [encodeCursor('orders', ['2026-11-18T00:00:00.000Z', 'o-1']), encodeCursor('tag-values', ['order', 'o-1'])]) {
      await expect(readSyncTagValues({ key: 'project', limit: 10, cursor })).rejects.toThrow(InvalidSyncCursorError);
    }
  });
});
