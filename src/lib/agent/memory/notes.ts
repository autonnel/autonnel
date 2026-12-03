import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import type { VisibleFunnels } from '@/lib/plugins/types';
import type { Principal } from '@/modules/shared-kernel/principal';
import { MemoryError, type MemoryAuthor } from './types';

export const NOTE_TITLE_MAX = 80;
export const NOTE_SUMMARY_MAX = 160;
export const NOTE_BODY_MAX_BYTES = 20 * 1024;

export type NoteScopeType = 'store' | 'goal' | 'watch' | 'funnel' | 'page';
export type NoteScope = { type: 'store' } | { type: Exclude<NoteScopeType, 'store'>; id: string };

export interface NoteView {
  id: string;
  title: string;
  summary: string;
  body: string;
  scope: NoteScope;
  source: 'person' | 'assistant';
  stale: boolean;
  staleReason: string | null;
  archivedAt: string | null;
  lastReadAt: string | null;
  updatedAt: string;
}

export interface NoteInput {
  title: string;
  summary: string;
  body: string;
  scope: NoteScope;
  source: 'person' | 'assistant';
}

export type NotePatch = Partial<Pick<NoteInput, 'title' | 'summary' | 'body'>>;

export const noteTarget = (id: string) => `note:${id}`;
export const scopeKey = (scope: NoteScope) => (scope.type === 'store' ? 'store' : `${scope.type}:${scope.id}`);
export function parseScopeKey(key: string | null | undefined): NoteScope | null {
  if (!key) return null;
  if (key === 'store') return { type: 'store' };
  const [type, ...rest] = key.split(':');
  const id = rest.join(':');
  if (!id || !['goal', 'watch', 'funnel', 'page'].includes(type!)) return null;
  return { type: type as Exclude<NoteScopeType, 'store'>, id };
}

export const sameScope = (a: NoteScope, b: NoteScope) => scopeKey(a) === scopeKey(b);

const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);

export function toNoteView(row: any): NoteView {
  return {
    id: row.id,
    title: row.title,
    summary: row.summary,
    body: row.body,
    scope: row.scopeType === 'store' || !row.scopeId ? { type: 'store' } : { type: row.scopeType, id: row.scopeId },
    source: row.source,
    stale: !!row.stale,
    staleReason: row.staleReason ?? null,
    archivedAt: iso(row.archivedAt),
    lastReadAt: iso(row.lastReadAt),
    updatedAt: iso(row.updatedAt)!,
  };
}

// What a revision stores for a note, so a restore can put every field back.
export const noteSnapshot = (note: NoteView) =>
  JSON.stringify({ title: note.title, summary: note.summary, body: note.body, scope: note.scope, archived: note.archivedAt !== null });

function checkFields(fields: NotePatch) {
  if (fields.title !== undefined && (fields.title.trim().length === 0 || fields.title.length > NOTE_TITLE_MAX)) {
    throw new MemoryError(`Title is limited to ${NOTE_TITLE_MAX} characters.`);
  }
  if (fields.summary !== undefined && fields.summary.length > NOTE_SUMMARY_MAX) {
    throw new MemoryError(`Summary is limited to ${NOTE_SUMMARY_MAX} characters.`);
  }
  if (fields.body !== undefined && new TextEncoder().encode(fields.body).length > NOTE_BODY_MAX_BYTES) {
    throw new MemoryError('Note body is limited to 20 KB.');
  }
}

const scopeWhere = (scope: NoteScope) => ({ scopeType: scope.type, scopeId: scope.type === 'store' ? null : scope.id });

const WRITE_ATTEMPTS = 5;

export class NoteRepository {
  constructor(private readonly db: any) {}

  async get(id: string): Promise<NoteView | null> {
    const row = await this.db.agentNote.findFirst({ where: { id } });
    return row ? toNoteView(row) : null;
  }

  async list(input: { scope?: NoteScope; archived?: boolean; limit: number; cursor?: string }): Promise<{ notes: NoteView[]; nextCursor: string | null }> {
    const rows = await this.db.agentNote.findMany({
      where: { ...(input.scope ? scopeWhere(input.scope) : {}), archivedAt: input.archived ? { not: null } : null },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      take: input.limit + 1,
      ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
    });
    const notes = rows.slice(0, input.limit).map(toNoteView);
    return { notes, nextCursor: rows.length > input.limit ? notes.at(-1)!.id : null };
  }

  async create(input: NoteInput, author: MemoryAuthor): Promise<NoteView> {
    checkFields(input);
    return this.db.$transaction(async (tx: any) => {
      const row = await tx.agentNote.create({
        data: {
          title: input.title.trim(),
          summary: input.summary.trim(),
          body: input.body,
          ...scopeWhere(input.scope),
          source: input.source,
          createdById: author.userId,
          updatedById: author.userId,
        },
      });
      const note = toNoteView(row);
      await tx.agentMemoryRevision.create({ data: revision(note.id, null, noteSnapshot(note), author) });
      return note;
    });
  }

  async update(id: string, patch: NotePatch, author: MemoryAuthor): Promise<NoteView> {
    checkFields(patch);
    return this.write(id, author, (current) => ({
      ...(patch.title !== undefined ? { title: patch.title.trim() } : {}),
      ...(patch.summary !== undefined ? { summary: patch.summary.trim() } : {}),
      ...(patch.body !== undefined ? { body: patch.body } : {}),
      ...(current.stale && patch.body !== undefined ? { stale: false, staleReason: null } : {}),
    }));
  }

  async archive(id: string, author: MemoryAuthor): Promise<NoteView> {
    return this.write(id, author, () => ({ archivedAt: new Date() }));
  }

  async unarchive(id: string, author: MemoryAuthor): Promise<NoteView> {
    return this.write(id, author, () => ({ archivedAt: null }));
  }

  async markStale(id: string, reason: string, author: MemoryAuthor): Promise<NoteView> {
    return this.write(id, author, () => ({ stale: true, staleReason: reason }));
  }

  // Puts back a revision's "before" state; a revision that created the note archives it.
  async restoreSnapshot(id: string, snapshot: string | null, author: MemoryAuthor): Promise<NoteView> {
    if (snapshot === null) return this.archive(id, author);
    const before = JSON.parse(snapshot) as { title: string; summary: string; body: string; archived: boolean };
    return this.write(id, author, (current) => ({
      title: before.title,
      summary: before.summary,
      body: before.body,
      archivedAt: before.archived ? (current.archivedAt ? new Date(current.archivedAt) : new Date()) : null,
    }));
  }

  async touchRead(id: string): Promise<void> {
    const row = await this.db.agentNote.findFirst({ where: { id }, select: { updatedAt: true } });
    if (row) await this.db.agentNote.update({ where: { id }, data: { lastReadAt: new Date(), updatedAt: row.updatedAt } });
  }

  private async write(id: string, author: MemoryAuthor, change: (current: NoteView) => Record<string, unknown>): Promise<NoteView> {
    // Compare-and-set on updatedAt, as for core memory: a concurrent edit makes this attempt retry on top of it.
    for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt++) {
      const next = await this.db.$transaction(async (tx: any) => {
        const row = await tx.agentNote.findFirst({ where: { id } });
        if (!row) throw new MemoryError('Note not found.');
        const current = toNoteView(row);
        const { count } = await tx.agentNote.updateMany({
          where: { id, updatedAt: row.updatedAt },
          data: { ...change(current), updatedById: author.userId },
        });
        if (!count) return null;
        const updated = toNoteView(await tx.agentNote.findFirst({ where: { id } }));
        await tx.agentMemoryRevision.create({ data: revision(id, noteSnapshot(current), noteSnapshot(updated), author) });
        return updated;
      });
      if (next) return next;
    }
    throw new MemoryError('The note changed while saving. Try again.');
  }
}

function revision(id: string, before: string | null, after: string | null, author: MemoryAuthor) {
  return {
    target: noteTarget(id),
    before,
    after,
    authorId: author.userId,
    authorKind: author.kind,
    reason: author.reason ?? null,
    conversationId: author.conversationId ?? null,
  };
}

export function makeNoteRepository(): NoteRepository {
  return new NoteRepository(getTenantPrisma());
}

export interface NoteViewer {
  principal: Principal;
  visible: VisibleFunnels;
  // null: the target no longer exists.
  canSeeGoal(id: string): Promise<boolean | null>;
  canSeeWatch(id: string): Promise<boolean | null>;
  pageFunnelIds(id: string): Promise<string[] | null>;
  funnelExists(id: string): Promise<boolean>;
  ownsTask(scope: { type: 'goal' | 'watch'; id: string }): Promise<boolean>;
}

const funnelVisible = (visible: VisibleFunnels, id: string) => visible.all || visible.funnelIds.includes(id);

export async function canSeeNote(note: Pick<NoteView, 'scope'>, viewer: NoteViewer): Promise<boolean> {
  const scope = note.scope;
  switch (scope.type) {
    case 'store':
      return true;
    case 'goal':
      return (await viewer.canSeeGoal(scope.id)) === true;
    case 'watch':
      return (await viewer.canSeeWatch(scope.id)) === true;
    case 'funnel':
      return (await viewer.funnelExists(scope.id)) && funnelVisible(viewer.visible, scope.id);
    case 'page': {
      const funnels = await viewer.pageFunnelIds(scope.id);
      if (funnels === null) return false;
      return viewer.visible.all || funnels.some((id) => funnelVisible(viewer.visible, id));
    }
  }
}
