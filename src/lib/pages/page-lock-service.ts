import { TotpError, getTotpStatus, verifyUserTotp, type UserTotpDb } from '@/lib/auth/user-totp';
import { recordAudit } from '@/lib/audit/record';

export const ENROLLED_AFTER_LOCK_MESSAGE =
  'This page was locked before your authenticator was set up. Ask someone who set theirs up earlier, or run npx autonnel pages:unlock on the server.';

export class PageNotFoundError extends Error {
  constructor() {
    super('Page not found');
    this.name = 'PageNotFoundError';
  }
}

interface LockRow {
  id: string;
  lockedAt: Date | null;
}

export interface PageLockDb extends UserTotpDb {
  page: {
    findFirst(args: { where: { id: string }; select: { id: true; lockedAt: true } }): Promise<LockRow | null>;
    updateMany(args: { where: { id: string }; data: { lockedAt: Date | null; lockedById: string | null } }): Promise<{ count: number }>;
  };
}

async function loadPage(db: PageLockDb, pageId: string): Promise<LockRow> {
  const page = await db.page.findFirst({ where: { id: pageId }, select: { id: true, lockedAt: true } });
  if (!page) throw new PageNotFoundError();
  return page;
}

export async function lockPage(db: PageLockDb, pageId: string, userId: string): Promise<{ lockedAt: Date }> {
  const page = await loadPage(db, pageId);
  if (!(await getTotpStatus(db, userId)).enrolled) {
    throw new TotpError('NOT_ENROLLED', 'Set up your authenticator app first.');
  }
  if (page.lockedAt) return { lockedAt: page.lockedAt };
  const lockedAt = new Date();
  await db.page.updateMany({ where: { id: pageId }, data: { lockedAt, lockedById: userId } });
  recordLockChange(pageId, true);
  return { lockedAt };
}

export async function unlockPage(db: PageLockDb, pageId: string, userId: string, code: string): Promise<void> {
  const page = await loadPage(db, pageId);
  if (!page.lockedAt) return;
  const result = await verifyUserTotp(db, userId, code);
  if (!result.enrolledAt) throw new TotpError('NOT_ENROLLED', 'Set up your authenticator app first.');
  if (result.enrolledAt.getTime() >= page.lockedAt.getTime()) {
    throw new TotpError('ENROLLED_AFTER_LOCK', ENROLLED_AFTER_LOCK_MESSAGE);
  }
  if (!result.ok) throw new TotpError('INVALID_CODE', 'Invalid code.');
  await db.page.updateMany({ where: { id: pageId }, data: { lockedAt: null, lockedById: null } });
  recordLockChange(pageId, false);
}

function recordLockChange(pageId: string, locked: boolean): void {
  recordAudit({
    action: locked ? 'page.locked' : 'page.unlocked',
    entityType: 'page',
    entityId: pageId,
    summary: locked ? 'Locked page' : 'Unlocked page',
    changes: [{ field: 'locked', before: !locked, after: locked }],
    context: { pageIds: [pageId] },
  });
}
