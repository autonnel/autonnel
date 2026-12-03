import { describe, it, expect, vi } from 'vitest';
import { assertPagesUnlocked, PageLockedError, PAGE_LOCKED_MESSAGE } from './page-lock';

function reader(locked: string[]) {
  return { page: { findMany: vi.fn(async () => locked.map((id) => ({ id }))) } };
}

describe('assertPagesUnlocked', () => {
  it('resolves when no page is locked', async () => {
    await expect(assertPagesUnlocked(reader([]), ['p1'])).resolves.toBeUndefined();
  });

  it('skips the query for an empty list', async () => {
    const db = reader([]);
    await assertPagesUnlocked(db, []);
    expect(db.page.findMany).not.toHaveBeenCalled();
  });

  it('throws PageLockedError listing the locked pages', async () => {
    const err = await assertPagesUnlocked(reader(['p1']), ['p1', 'p2']).catch((e) => e);
    expect(err).toBeInstanceOf(PageLockedError);
    expect(err.pageIds).toEqual(['p1']);
    expect(err.code).toBe('PAGE_LOCKED');
    expect(err.message).toBe(PAGE_LOCKED_MESSAGE);
  });

  it('dedupes ids before querying', async () => {
    const db = reader([]);
    await assertPagesUnlocked(db, ['a', 'a', 'b']);
    expect(db.page.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['a', 'b'] }, lockedAt: { not: null } },
      select: { id: true },
    });
  });
});
