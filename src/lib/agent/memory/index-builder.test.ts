import { describe, it, expect } from 'vitest';
import { buildNoteIndex, NOTE_INDEX_LIMIT } from './index-builder';
import type { NoteView } from './notes';

const note = (id: string, over: Partial<NoteView> = {}): NoteView => ({
  id,
  title: `T ${id}`,
  summary: `S ${id}`,
  body: '',
  scope: { type: 'store' },
  source: 'person',
  stale: false,
  staleReason: null,
  archivedAt: null,
  lastReadAt: null,
  updatedAt: '2026-12-03T10:00:00.000Z',
  ...over,
});

const guide = { key: 'overview', title: 'Overview', summary: 'Map of the admin', body: '' };

describe('buildNoteIndex', () => {
  it('lists task notes, then guides, then store notes by last read', () => {
    const index = buildNoteIndex({
      notes: [
        note('a', { lastReadAt: '2026-12-01T00:00:00.000Z' }),
        note('b', { lastReadAt: '2026-12-02T00:00:00.000Z' }),
        note('g', { scope: { type: 'goal', id: 'g1' } }),
        note('f', { scope: { type: 'funnel', id: 'f9' } }),
      ],
      guides: [guide],
      taskScopes: [{ type: 'goal', id: 'g1' }],
    });
    expect(index.split('\n')).toEqual([
      'Notes and guides (read one with read_note):',
      'g · T g · S g',
      'guide:overview · Overview · Map of the admin',
      'b · T b · S b',
      'a · T a · S a',
    ]);
  });

  it('marks stale notes', () => {
    expect(buildNoteIndex({ notes: [note('a', { stale: true })], guides: [], taskScopes: [] })).toContain('a · T a · S a (stale)');
  });

  it('stops at 40 entries and says how many more there are', () => {
    const notes = Array.from({ length: 45 }, (_, i) => note(`n${i}`));
    const lines = buildNoteIndex({ notes, guides: [], taskScopes: [] }).split('\n');
    expect(NOTE_INDEX_LIMIT).toBe(40);
    expect(lines).toHaveLength(42);
    expect(lines.at(-1)).toBe('5 more: use list_notes.');
  });

  it('is empty when there is nothing to list', () => {
    expect(buildNoteIndex({ notes: [], guides: [], taskScopes: [] })).toBe('');
  });
});
