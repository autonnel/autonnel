import { sameScope, type NoteScope, type NoteView } from './notes';

export const NOTE_INDEX_LIMIT = 40;

export interface GuideEntry {
  key: string;
  title: string;
  summary: string;
  body: string;
}

export const guideId = (key: string) => `guide:${key}`;

const line = (id: string, title: string, summary: string, stale = false) => `${id} · ${title} · ${summary}${stale ? ' (stale)' : ''}`;

export function buildNoteIndex(input: { notes: NoteView[]; guides: GuideEntry[]; taskScopes: NoteScope[]; limit?: number }): string {
  const limit = input.limit ?? NOTE_INDEX_LIMIT;
  const isTask = (note: NoteView) => input.taskScopes.some((scope) => sameScope(scope, note.scope));
  const byRead = (a: NoteView, b: NoteView) => (b.lastReadAt ?? '').localeCompare(a.lastReadAt ?? '');
  const entries = [
    ...input.notes.filter(isTask).map((n) => line(n.id, n.title, n.summary, n.stale)),
    ...input.guides.map((g) => line(guideId(g.key), g.title, g.summary)),
    ...input.notes
      .filter((n) => n.scope.type === 'store' && !isTask(n))
      .sort(byRead)
      .map((n) => line(n.id, n.title, n.summary, n.stale)),
  ];
  if (entries.length === 0) return '';
  const shown = entries.slice(0, limit);
  const rest = entries.length - shown.length;
  return ['Notes and guides (read one with read_note):', ...shown, ...(rest > 0 ? [`${rest} more: use list_notes.`] : [])].join('\n');
}
