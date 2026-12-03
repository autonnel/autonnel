import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { toFeatureKey } from '@/modules/shared-kernel/feature-key';
import type { Principal } from '@/modules/shared-kernel/principal';
import { makeNoteRepository, type NoteRepository, type NoteScope } from './notes';
import { makeMemoryRepository, type MemoryRepository } from './repository';
import { MemoryError, STORE_OWNER_KEY, type MemoryAuthor } from './types';

export type MemoryOp =
  | { kind: 'core.replace'; scope: 'store' | 'me'; text: string }
  | { kind: 'note.save'; title: string; summary: string; body: string; scope: NoteScope }
  | { kind: 'note.update'; id: string; title?: string; summary?: string; body?: string }
  | { kind: 'note.archive'; id: string };

export const STALE_SUGGESTION =
  'This changed after the suggestion was made, so accepting it would undo that change. Dismiss it and make the change by hand.';

export const SUGGESTED_NOTE = 'Saved as a suggestion for someone with Settings: Agent to accept.';

export interface MemoryStores {
  memory: Pick<MemoryRepository, 'readCore' | 'writeCore'>;
  notes: Pick<NoteRepository, 'get' | 'create' | 'update' | 'archive'>;
}

export interface SuggestionView {
  id: string;
  authorId: string | null;
  conversationId: string | null;
  op: MemoryOp;
  reason: string | null;
  status: 'pending' | 'accepted' | 'dismissed';
  decidedBy: string | null;
  createdAt: string;
}

const SETTINGS_AGENT = toFeatureKey('SETTINGS_AGENT');

// Store-wide memory is changed directly only by people with Settings: Agent; the rest is suggested.
// Scoped notes are never suggested: the caller refuses them when the target is not visible.
// othersTask: the note belongs to a goal or watch someone else owns, whose reviews read it.
export function needsSuggestion(op: MemoryOp, principal: Principal, noteScope?: NoteScope, othersTask = false): boolean {
  if (principal.permissions.has(SETTINGS_AGENT)) return false;
  if (othersTask) return true;
  switch (op.kind) {
    case 'core.replace':
      return op.scope === 'store';
    case 'note.save':
      return op.scope.type === 'store';
    default:
      return noteScope?.type === 'store';
  }
}

export async function applyMemoryOp(op: MemoryOp, author: MemoryAuthor, stores: MemoryStores): Promise<unknown> {
  switch (op.kind) {
    case 'core.replace': {
      const ownerKey = op.scope === 'store' ? STORE_OWNER_KEY : author.userId;
      if (!ownerKey) throw new MemoryError('Personal memory needs a person.');
      const saved = await stores.memory.writeCore(ownerKey, op.text, author);
      return { saved: true, scope: op.scope, characters: saved.text.length };
    }
    case 'note.save': {
      const note = await stores.notes.create({ title: op.title, summary: op.summary, body: op.body, scope: op.scope, source: 'assistant' }, author);
      return { saved: true, id: note.id };
    }
    case 'note.update':
      await stores.notes.update(op.id, { title: op.title, summary: op.summary, body: op.body }, author);
      return { saved: true, id: op.id };
    case 'note.archive':
      await stores.notes.archive(op.id, author);
      return { archived: true, id: op.id };
  }
}

// What the suggested change was based on: accepting it later must not undo a change made since.
async function baseOf(op: MemoryOp, stores: MemoryStores): Promise<string | null> {
  if (op.kind === 'core.replace' && op.scope === 'store') return (await stores.memory.readCore(STORE_OWNER_KEY)).text;
  if (op.kind === 'note.update' || op.kind === 'note.archive') return (await stores.notes.get(op.id))?.updatedAt ?? null;
  return null;
}

function toView(row: any): SuggestionView {
  const { base: _base, ...op } = (row.op ?? {}) as MemoryOp & { base?: unknown };
  return {
    id: row.id,
    authorId: row.authorId ?? null,
    conversationId: row.conversationId ?? null,
    op: op as MemoryOp,
    reason: row.reason ?? null,
    status: row.status,
    decidedBy: row.decidedBy ?? null,
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

export class MemorySuggestions {
  constructor(
    private readonly db: any,
    private readonly stores: MemoryStores,
  ) {}

  async suggest(op: MemoryOp, author: MemoryAuthor): Promise<{ id: string }> {
    const row = await this.db.agentMemorySuggestion.create({
      data: {
        authorId: author.userId,
        conversationId: author.conversationId ?? null,
        op: { ...op, base: await baseOf(op, this.stores) },
        reason: author.reason ?? null,
        status: 'pending',
      },
    });
    return { id: row.id };
  }

  async list(status: SuggestionView['status'] = 'pending', limit = 100): Promise<SuggestionView[]> {
    const rows = await this.db.agentMemorySuggestion.findMany({ where: { status }, orderBy: { createdAt: 'desc' }, take: limit });
    return rows.map(toView);
  }

  async countPending(): Promise<number> {
    return this.db.agentMemorySuggestion.count({ where: { status: 'pending' } });
  }

  async decide(id: string, decision: 'accept' | 'dismiss', userId: string): Promise<SuggestionView> {
    const row = await this.db.agentMemorySuggestion.findFirst({ where: { id } });
    if (!row) throw new MemoryError('Suggestion not found.');
    if (row.status !== 'pending') throw new MemoryError('This suggestion was already decided.');
    const base = (row.op as { base?: string | null }).base;
    if (decision === 'accept' && base !== undefined && base !== (await baseOf(toView(row).op, this.stores))) throw new MemoryError(STALE_SUGGESTION);
    const claimed = await this.db.agentMemorySuggestion.updateMany({
      where: { id, status: 'pending' },
      data: { status: decision === 'accept' ? 'accepted' : 'dismissed', decidedBy: userId },
    });
    if (claimed.count === 0) throw new MemoryError('This suggestion was already decided.');
    if (decision === 'accept') {
      const view = toView(row);
      try {
        await applyMemoryOp(
          view.op,
          { kind: 'assistant', userId: view.authorId, conversationId: view.conversationId, reason: `${view.reason ?? 'Suggested'} (accepted)` },
          this.stores,
        );
      } catch (error) {
        await this.db.agentMemorySuggestion.updateMany({ where: { id }, data: { status: 'pending', decidedBy: null } });
        throw error;
      }
    }
    return toView((await this.db.agentMemorySuggestion.findFirst({ where: { id } }))!);
  }
}

export function makeMemorySuggestions(): MemorySuggestions {
  return new MemorySuggestions(getTenantPrisma(), { memory: makeMemoryRepository(), notes: makeNoteRepository() });
}
