import { createLogger } from '@/lib/logger';
import { MemoryRepository, coreLimit } from './repository';
import { NoteRepository, noteTarget, toNoteView, type NoteScope, type NoteView } from './notes';
import type { MemoryAuthor } from './types';

export const ARCHIVE_UNREAD_DAYS = 90;
export const PURGE_ARCHIVED_DAYS = 180;
export const COMPACT_FILL_RATIO = 0.8;
export const COMPACT_AFTER_EDITS = 5;
export const COMPACTION_REASON = 'compaction';
export const COMPACT_MAX_MODEL_CALLS = 20;
const CHECKED_REASON = `${COMPACTION_REASON}: checked, no shorter rewrite`;
const DUPLICATE_TITLE_CHARS = 40;
const NOTES_SCANNED = 500;
const ID_TOKEN = /\bc[a-z0-9]{20,30}\b/g;
const DAY_MS = 86_400_000;

export const REWRITE_INSTRUCTION = 'Rewrite shorter. Keep every distinct instruction or fact; merge repeats; do not add anything.';

const log = createLogger('agent:memory-compact');

export interface CompactionDeps {
  db: any;
  now: Date;
  // null when no model is available: the model steps are skipped, the rest still runs.
  rewrite: ((text: string, limit: number) => Promise<string | null>) | null;
  merge: ((notes: NoteView[]) => Promise<{ title: string; summary: string; body: string } | null>) | null;
  // Epoch ms after which no more model calls start.
  deadline?: number;
  targetExists(scope: NoteScope): Promise<boolean>;
  // Ids among these that the audit log records as deleted.
  deletedIds(ids: string[]): Promise<Set<string>>;
}

class ModelCalls {
  private used = 0;
  constructor(private readonly deadline: number) {}
  take(): boolean {
    if (this.used >= COMPACT_MAX_MODEL_CALLS || Date.now() >= this.deadline) return false;
    this.used++;
    return true;
  }
}

export interface CompactionResult {
  rewritten: number;
  archived: number;
  stale: number;
  merged: number;
  purged: number;
}

const assistant = (reason: string): MemoryAuthor => ({ kind: 'assistant', userId: null, reason });

async function rewriteCores(deps: CompactionDeps, memory: MemoryRepository, calls: ModelCalls): Promise<number> {
  const rewrite = deps.rewrite;
  if (!rewrite) return 0;
  let rewritten = 0;
  const rows: Array<{ ownerKey: string; text: string }> = await deps.db.agentMemory.findMany({ where: {} });
  for (const row of rows) {
    if (!row.text.trim()) continue;
    const limit = coreLimit(row.ownerKey);
    const revisions = await memory.listRevisions(`core:${row.ownerKey}`, COMPACT_AFTER_EDITS + 1);
    const last = revisions.findIndex((r) => r.reason?.startsWith(COMPACTION_REASON));
    const edits = last === -1 ? revisions.length : last;
    if (edits === 0) continue;
    if (row.text.length <= limit * COMPACT_FILL_RATIO && edits < COMPACT_AFTER_EDITS) continue;
    if (!calls.take()) break;
    try {
      const next = (await rewrite(row.text, limit))?.trim() ?? '';
      if (!next || next.length >= row.text.length) {
        await memory.writeCore(row.ownerKey, row.text, assistant(CHECKED_REASON));
        continue;
      }
      await memory.writeCore(row.ownerKey, next, assistant(COMPACTION_REASON));
      rewritten++;
    } catch (error) {
      log.warn('core memory rewrite failed', { ownerKey: row.ownerKey === 'store' ? 'store' : 'personal', error });
    }
  }
  return rewritten;
}

async function tidyNotes(deps: CompactionDeps, notes: NoteRepository): Promise<Pick<CompactionResult, 'archived' | 'stale'>> {
  let archived = 0;
  let stale = 0;
  const rows = await deps.db.agentNote.findMany({ where: { archivedAt: null }, orderBy: { updatedAt: 'desc' }, take: NOTES_SCANNED });
  const unreadBefore = new Date(deps.now.getTime() - ARCHIVE_UNREAD_DAYS * DAY_MS);
  for (const note of rows.map(toNoteView) as NoteView[]) {
    try {
      if (note.scope.type !== 'store' && !(await deps.targetExists(note.scope))) {
        await notes.archive(note.id, assistant(`The ${note.scope.type} it belongs to was deleted.`));
        archived++;
        continue;
      }
      const lastUse = new Date(note.lastReadAt ?? note.updatedAt);
      if (note.scope.type === 'store' && lastUse < unreadBefore) {
        await notes.archive(note.id, assistant(`Not read for ${ARCHIVE_UNREAD_DAYS} days.`));
        archived++;
        continue;
      }
      if (note.stale) continue;
      const ids = [...new Set(note.body.match(ID_TOKEN) ?? [])];
      if (ids.length === 0) continue;
      const deleted = await deps.deletedIds(ids);
      const missing = ids.find((id) => deleted.has(id));
      if (missing) {
        await notes.markStale(note.id, `Names ${missing}, which no longer exists.`, assistant('Names something that was deleted.'));
        stale++;
      }
    } catch (error) {
      log.warn('note upkeep failed', { noteId: note.id, error });
    }
  }
  return { archived, stale };
}

async function mergeDuplicates(deps: CompactionDeps, notes: NoteRepository, calls: ModelCalls): Promise<number> {
  const merge = deps.merge;
  if (!merge) return 0;
  const rows = await deps.db.agentNote.findMany({ where: { archivedAt: null, scopeType: 'store' }, orderBy: { updatedAt: 'desc' }, take: NOTES_SCANNED });
  const groups = new Map<string, NoteView[]>();
  for (const note of rows.map(toNoteView) as NoteView[]) {
    const key = note.title.trim().toLowerCase().slice(0, DUPLICATE_TITLE_CHARS);
    groups.set(key, [...(groups.get(key) ?? []), note]);
  }
  let merged = 0;
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const [newest, ...rest] = group;
    if (!calls.take()) break;
    try {
      const result = await merge(group);
      if (!result?.body.trim()) continue;
      await notes.update(newest!.id, result, assistant('Merged notes with the same title.'));
      for (const note of rest) await notes.archive(note.id, assistant(`merged into ${newest!.id}`));
      merged++;
    } catch (error) {
      log.warn('note merge failed', { noteId: newest!.id, error });
    }
  }
  return merged;
}

async function purgeArchived(deps: CompactionDeps): Promise<number> {
  const before = new Date(deps.now.getTime() - PURGE_ARCHIVED_DAYS * DAY_MS);
  const rows: Array<{ id: string }> = await deps.db.agentNote.findMany({ where: { archivedAt: { lt: before } }, take: NOTES_SCANNED });
  if (rows.length === 0) return 0;
  const ids = rows.map((r) => r.id);
  await deps.db.agentMemoryRevision.deleteMany({ where: { target: { in: ids.map(noteTarget) } } });
  const res = await deps.db.agentNote.deleteMany({ where: { id: { in: ids } } });
  return res.count;
}

export async function runMemoryCompaction(deps: CompactionDeps): Promise<CompactionResult> {
  const memory = new MemoryRepository(deps.db);
  const notes = new NoteRepository(deps.db);
  // Model-free upkeep first, so a short tick or a missing model never skips it.
  const { archived, stale } = await tidyNotes(deps, notes);
  const purged = await purgeArchived(deps);
  const calls = new ModelCalls(deps.deadline ?? Number.POSITIVE_INFINITY);
  const rewritten = await rewriteCores(deps, memory, calls);
  const merged = await mergeDuplicates(deps, notes, calls);
  return { rewritten, archived, stale, merged, purged };
}

export async function runDailyCompaction(input: {
  day: string;
  claimDay(day: string): Promise<boolean>;
  compact(): Promise<CompactionResult>;
}): Promise<boolean> {
  if (!(await input.claimDay(input.day))) return false;
  const result = await input.compact();
  log.info('memory compaction done', { day: input.day, ...result });
  return true;
}
