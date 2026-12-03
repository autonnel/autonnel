export const PAGE_LOCKED_MESSAGE = 'Page is locked. A person must unlock it in the admin.';

export class PageLockedError extends Error {
  readonly code = 'PAGE_LOCKED';
  constructor(readonly pageIds: string[]) {
    super(PAGE_LOCKED_MESSAGE);
    this.name = 'PageLockedError';
  }
}

export interface PageLockReader {
  page: {
    findMany(args: {
      where: { id: { in: string[] }; lockedAt: { not: null } };
      select: { id: true };
    }): Promise<Array<{ id: string }>>;
  };
}

export async function assertPagesUnlocked(db: PageLockReader, pageIds: Iterable<string>): Promise<void> {
  const ids = [...new Set(pageIds)].filter(Boolean);
  if (ids.length === 0) return;
  const locked = await db.page.findMany({ where: { id: { in: ids }, lockedAt: { not: null } }, select: { id: true } });
  if (locked.length > 0) throw new PageLockedError(locked.map((r) => r.id));
}
