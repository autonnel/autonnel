import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { MemoryError, STORE_OWNER_KEY, type CoreMemoryView, type MemoryAuthor, type RevisionView } from './types';

export const STORE_CORE_MAX = 3000;
export const PERSONAL_CORE_MAX = 1500;

const WRITE_ATTEMPTS = 5;

const coreTarget = (ownerKey: string) => `core:${ownerKey}`;

export function coreLimit(ownerKey: string): number {
  return ownerKey === STORE_OWNER_KEY ? STORE_CORE_MAX : PERSONAL_CORE_MAX;
}

export function toRevisionView(row: any): RevisionView {
  return {
    id: row.id,
    target: row.target,
    before: row.before ?? null,
    after: row.after ?? null,
    authorId: row.authorId ?? null,
    authorKind: row.authorKind,
    reason: row.reason ?? null,
    conversationId: row.conversationId ?? null,
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

export class MemoryRepository {
  constructor(private readonly db: any) {}

  async readCore(ownerKey: string): Promise<CoreMemoryView> {
    const row = await this.db.agentMemory.findFirst({ where: { ownerKey } });
    return row
      ? { text: row.text, updatedAt: new Date(row.updatedAt).toISOString(), updatedBy: row.updatedBy ?? null }
      : { text: '', updatedAt: null, updatedBy: null };
  }

  async writeCore(ownerKey: string, text: string, author: MemoryAuthor): Promise<CoreMemoryView> {
    const limit = coreLimit(ownerKey);
    if (text.length > limit) {
      throw new MemoryError(`${ownerKey === STORE_OWNER_KEY ? 'Store' : 'Personal'} memory is limited to ${limit} characters.`);
    }
    // Compare-and-set on the previous text: a concurrent writer makes this attempt miss and retry on top
    // of its text, so every revision's before is the text it replaced.
    for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt++) {
      const written = await this.db.$transaction(async (tx: any) => {
        const current = await tx.agentMemory.findFirst({ where: { ownerKey } });
        const before: string | null = current?.text ?? null;
        const { count } = current
          ? await tx.agentMemory.updateMany({ where: { id: current.id, text: current.text }, data: { text, updatedBy: author.userId } })
          : await tx.agentMemory.createMany({ data: [{ ownerKey, text, updatedBy: author.userId }], skipDuplicates: true });
        if (!count) return false;
        await tx.agentMemoryRevision.create({ data: this.revisionData(coreTarget(ownerKey), before, text, author) });
        return true;
      });
      if (written) return this.readCore(ownerKey);
    }
    throw new MemoryError('Memory changed while saving. Try again.');
  }

  async listRevisions(target: string, limit = 50): Promise<RevisionView[]> {
    const rows = await this.db.agentMemoryRevision.findMany({ where: { target }, orderBy: { createdAt: 'desc' }, take: limit });
    return rows.map(toRevisionView);
  }

  async getRevision(id: string): Promise<RevisionView | null> {
    const row = await this.db.agentMemoryRevision.findFirst({ where: { id } });
    return row ? toRevisionView(row) : null;
  }

  async restoreRevision(id: string, author: MemoryAuthor): Promise<void> {
    const revision = await this.getRevision(id);
    if (!revision) throw new MemoryError('Revision not found.');
    const reason = `Restored revision ${id}`;
    if (revision.target.startsWith('core:')) {
      await this.writeCore(revision.target.slice('core:'.length), revision.before ?? '', { ...author, reason });
      return;
    }
    throw new MemoryError('This revision cannot be restored.');
  }

  revisionData(target: string, before: string | null, after: string | null, author: MemoryAuthor) {
    return {
      target,
      before,
      after,
      authorId: author.userId,
      authorKind: author.kind,
      reason: author.reason ?? null,
      conversationId: author.conversationId ?? null,
    };
  }
}

export function makeMemoryRepository(): MemoryRepository {
  return new MemoryRepository(getTenantPrisma());
}
