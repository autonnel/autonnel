import type { VisibleFunnels } from '@/lib/plugins/types';
import type { Principal } from '@/modules/shared-kernel/principal';
import { renderMemoryBlock, type AgentMemoryContext } from '../prompt';
import { listGuides } from './guides';
import { buildNoteIndex, type GuideEntry } from './index-builder';
import { canSeeNote, makeNoteRepository, sameScope, scopeKey, type NoteRepository, type NoteScope, type NoteView, type NoteViewer } from './notes';
import { makeMemoryRepository, type MemoryRepository } from './repository';
import { STORE_OWNER_KEY } from './types';
import { makeNoteViewer } from './viewer';

export const TASK_NOTES_MAX_BYTES = 8 * 1024;
const INDEX_CANDIDATES = 200;
const SCOPE_CANDIDATES = 20;

export interface MemoryContextInput {
  principal: Principal;
  visible: VisibleFunnels;
  taskScopes?: NoteScope[];
}

export interface LoadedMemory extends AgentMemoryContext {
  // Bodies of the goal and watch notes of the task, for the first message.
  taskNotes: string;
}

export interface ComposeDeps {
  memory: Pick<MemoryRepository, 'readCore'>;
  notes: Pick<NoteRepository, 'list'>;
  viewer: NoteViewer;
  guides: GuideEntry[];
}

const byteLength = (text: string) => new TextEncoder().encode(text).length;

function renderTaskNotes(notes: NoteView[]): string {
  const parts: string[] = [];
  let used = 0;
  for (const note of notes) {
    const part = `## ${note.title}\n${note.body}`;
    const size = byteLength(part) + 2;
    if (used + size > TASK_NOTES_MAX_BYTES) {
      parts.push(`(more notes for this task: read them with read_note)`);
      break;
    }
    parts.push(part);
    used += size;
  }
  return parts.join('\n\n');
}

export function withTaskNotes(message: string, taskNotes: string): string {
  return taskNotes ? `${message}\n\nNotes for this task:\n${taskNotes}` : message;
}

export async function composeAgentMemory(input: MemoryContextInput, deps: ComposeDeps): Promise<LoadedMemory> {
  const taskScopes = input.taskScopes ?? [];
  const [store, personal, general, ...scoped] = await Promise.all([
    deps.memory.readCore(STORE_OWNER_KEY),
    deps.memory.readCore(input.principal.userId),
    deps.notes.list({ scope: { type: 'store' }, limit: INDEX_CANDIDATES }),
    ...taskScopes.map((scope) => deps.notes.list({ scope, limit: SCOPE_CANDIDATES })),
  ]);
  const candidates = new Map<string, NoteView>();
  for (const page of [...scoped, general]) for (const note of page.notes) candidates.set(note.id, note);
  const visible: NoteView[] = [];
  for (const note of candidates.values()) if (await canSeeNote(note, deps.viewer)) visible.push(note);

  const loadable = new Set(taskScopes.filter((s) => s.type === 'goal' || s.type === 'watch').map(scopeKey));
  const taskNotes = renderTaskNotes(
    taskScopes.flatMap((scope) => (loadable.has(scopeKey(scope)) ? visible.filter((n) => sameScope(n.scope, scope)) : [])),
  );
  return {
    store: store.text,
    personal: personal.text,
    index: buildNoteIndex({ notes: visible, guides: deps.guides, taskScopes }),
    taskNotes,
  };
}

export async function loadAgentMemory(input: MemoryContextInput): Promise<LoadedMemory> {
  return composeAgentMemory(input, {
    memory: makeMemoryRepository(),
    notes: makeNoteRepository(),
    viewer: makeNoteViewer(input.principal, input.visible),
    guides: listGuides(),
  });
}

// For watch investigations: the system part and the task notes for the first message.
export async function loadWatchMemory(input: MemoryContextInput): Promise<{ system: string; notes: string }> {
  const memory = await loadAgentMemory(input);
  return { system: renderMemoryBlock(memory), notes: memory.taskNotes };
}
