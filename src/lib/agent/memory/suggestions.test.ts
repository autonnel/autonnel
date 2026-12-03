import { describe, it, expect } from 'vitest';
import { PermissionSet } from '@/modules/shared-kernel/permission-set';
import { toFeatureKey } from '@/modules/shared-kernel/feature-key';
import { makeMemoryDb } from './memory.fixtures';
import { MemoryRepository } from './repository';
import { NoteRepository } from './notes';
import { applyMemoryOp, MemorySuggestions, needsSuggestion, STALE_SUGGESTION, type MemoryOp } from './suggestions';

const principal = (features: string[]) => ({ kind: 'user' as const, userId: 'u2', tenantId: 't1', permissions: PermissionSet.of(features.map(toFeatureKey)) });

function setup() {
  const db = makeMemoryDb();
  const stores = { memory: new MemoryRepository(db), notes: new NoteRepository(db) };
  return { db, stores, suggestions: new MemorySuggestions(db, stores) };
}

const storeNote: MemoryOp = { kind: 'note.save', title: 'Rovina', summary: 'hands off', body: 'Never touch Rovina pages.', scope: { type: 'store' } };
const member = { kind: 'assistant' as const, userId: 'u2', conversationId: 'c7', reason: 'user asked' };

describe('needsSuggestion', () => {
  it('routes store memory and store notes through a suggestion without Settings: Agent', () => {
    expect(needsSuggestion({ kind: 'core.replace', scope: 'store', text: 'x' }, principal(['AGENT']))).toBe(true);
    expect(needsSuggestion(storeNote, principal(['AGENT']))).toBe(true);
    expect(needsSuggestion({ kind: 'note.archive', id: 'n1' }, principal(['AGENT']), { type: 'store' })).toBe(true);
    expect(needsSuggestion(storeNote, principal(['AGENT', 'SETTINGS_AGENT']))).toBe(false);
  });

  it('never for personal memory or notes scoped to something', () => {
    expect(needsSuggestion({ kind: 'core.replace', scope: 'me', text: 'x' }, principal(['AGENT']))).toBe(false);
    expect(needsSuggestion({ ...storeNote, scope: { type: 'funnel', id: 'f1' } } as MemoryOp, principal(['AGENT']))).toBe(false);
    expect(needsSuggestion({ kind: 'note.update', id: 'n1', body: 'b' }, principal(['AGENT']), { type: 'page', id: 'p1' })).toBe(false);
  });
});

describe('MemorySuggestions', () => {
  it('a store note from a member is a pending suggestion and no note', async () => {
    const { db, suggestions } = setup();
    const { id } = await suggestions.suggest(storeNote, member);
    expect(db.agentNote.rows).toHaveLength(0);
    expect(await suggestions.list('pending')).toMatchObject([{ id, authorId: 'u2', conversationId: 'c7', reason: 'user asked', op: storeNote, status: 'pending' }]);
  });

  it('accept applies it with the original author on the revision', async () => {
    const { db, suggestions } = setup();
    const { id } = await suggestions.suggest(storeNote, member);
    await suggestions.decide(id, 'accept', 'admin1');
    expect(db.agentNote.rows).toHaveLength(1);
    expect(db.agentMemoryRevision.rows[0]).toMatchObject({ authorId: 'u2', authorKind: 'assistant', conversationId: 'c7' });
    expect(db.agentMemoryRevision.rows[0].reason).toBe('user asked (accepted)');
    expect(db.agentMemorySuggestion.rows[0]).toMatchObject({ status: 'accepted', decidedBy: 'admin1' });
  });

  it('dismiss leaves memory unchanged, and a decided suggestion cannot be decided again', async () => {
    const { db, stores, suggestions } = setup();
    const { id } = await suggestions.suggest({ kind: 'core.replace', scope: 'store', text: 'Reports in EUR.' }, member);
    await suggestions.decide(id, 'dismiss', 'admin1');
    expect((await stores.memory.readCore('store')).text).toBe('');
    expect(db.agentMemoryRevision.rows).toHaveLength(0);
    await expect(suggestions.decide(id, 'accept', 'admin1')).rejects.toThrow('This suggestion was already decided.');
  });

  it('refuses to accept a store memory text written before a later change, and keeps it pending', async () => {
    const { stores, suggestions } = setup();
    await stores.memory.writeCore('store', 'Reports in USD.', member);
    const { id } = await suggestions.suggest({ kind: 'core.replace', scope: 'store', text: 'Reports in USD.\nNo Alaska.' }, member);
    await stores.memory.writeCore('store', 'Reports in USD.\nRefunds need a manager.', member);
    await expect(suggestions.decide(id, 'accept', 'admin1')).rejects.toThrow(STALE_SUGGESTION);
    expect((await stores.memory.readCore('store')).text).toBe('Reports in USD.\nRefunds need a manager.');
    expect((await suggestions.list('pending')).map((x) => x.id)).toEqual([id]);
    expect((await suggestions.list('pending'))[0]!.op).toEqual({ kind: 'core.replace', scope: 'store', text: 'Reports in USD.\nNo Alaska.' });
  });

  it('refuses to accept a note edit when the note changed after it was suggested', async () => {
    const { stores, suggestions } = setup();
    const note = await stores.notes.create({ title: 'T', summary: 's', body: 'one', scope: { type: 'store' }, source: 'person' }, member);
    const { id } = await suggestions.suggest({ kind: 'note.update', id: note.id, body: 'two' }, member);
    await stores.notes.update(note.id, { body: 'three' }, member);
    await expect(suggestions.decide(id, 'accept', 'admin1')).rejects.toThrow(STALE_SUGGESTION);
    expect((await stores.notes.get(note.id))!.body).toBe('three');
  });
});

describe('applyMemoryOp', () => {
  it('writes each kind of op', async () => {
    const { stores } = setup();
    await applyMemoryOp({ kind: 'core.replace', scope: 'store', text: 'USD' }, member, stores);
    const saved = (await applyMemoryOp(storeNote, member, stores)) as { id: string };
    await applyMemoryOp({ kind: 'note.update', id: saved.id, body: 'Changed.' }, member, stores);
    expect((await stores.notes.get(saved.id))!.body).toBe('Changed.');
    await applyMemoryOp({ kind: 'note.archive', id: saved.id }, member, stores);
    expect((await stores.notes.get(saved.id))!.archivedAt).not.toBeNull();
    expect((await stores.memory.readCore('store')).text).toBe('USD');
  });

  it('writes the personal core of the author for scope me', async () => {
    const { stores } = setup();
    await applyMemoryOp({ kind: 'core.replace', scope: 'me', text: 'Short.' }, member, stores);
    expect((await stores.memory.readCore('u2')).text).toBe('Short.');
  });
});
