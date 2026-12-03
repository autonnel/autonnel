import { describe, it, expect, vi } from 'vitest';
import { PermissionSet } from '@/modules/shared-kernel/permission-set';
import { toFeatureKey } from '@/modules/shared-kernel/feature-key';
import type { Principal } from '@/modules/shared-kernel/principal';
import { MemoryRepository, PERSONAL_CORE_MAX } from './repository';
import { memoryAgentTools, STORE_NAMES_ENTITY_ERROR, STORE_NOTE_NAMES_ENTITY_ERROR } from './tools';
import { MemorySuggestions, SUGGESTED_NOTE } from './suggestions';
import { NoteRepository, type NoteViewer } from './notes';
import { makeMemoryDb } from './memory.fixtures';
import { ToolAccessError } from '../loop';

const principal = (features: string[], userId = 'u1'): Principal => ({
  kind: 'user',
  userId,
  tenantId: 't1',
  permissions: PermissionSet.of(features.map(toFeatureKey)),
});

function fakeRepo() {
  const rows: any[] = [];
  const revisions: any[] = [];
  const db: any = {
    agentMemory: {
      findFirst: async ({ where }: any) => rows.find((r) => r.ownerKey === where.ownerKey) ?? null,
      create: async ({ data }: any) => rows.push({ id: `m${rows.length}`, updatedAt: new Date(), ...data }),
      update: async ({ where, data }: any) => Object.assign(rows.find((r) => r.id === where.id), data),
      updateMany: async ({ where, data }: any) => {
        const hits = rows.filter((r) => Object.entries(where).every(([k, v]) => r[k] === v));
        hits.forEach((r) => Object.assign(r, data));
        return { count: hits.length };
      },
      createMany: async ({ data }: any) => {
        const fresh = data.filter((d: any) => !rows.some((r) => r.ownerKey === d.ownerKey));
        fresh.forEach((d: any) => rows.push({ id: `m${rows.length + 100}`, updatedAt: new Date(), ...d }));
        return { count: fresh.length };
      },
    },
    agentMemoryRevision: { create: async ({ data }: any) => revisions.push(data) },
  };
  db.$transaction = (fn: any) => fn(db);
  return { repo: new MemoryRepository(db), revisions };
}

function tools(features: string[], knownIds = async (_ids: string[]) => new Set<string>()) {
  const { repo, revisions } = fakeRepo();
  const suggested: unknown[] = [];
  const list = memoryAgentTools({
    suggestions: () => ({ suggest: async (op, author) => (suggested.push({ op, author }), { id: 's1' }) }),
    principal: principal(features),
    visible: { all: true },
    repository: () => repo,
    notes: () => new NoteRepository(makeMemoryDb()),
    viewer: () => {
      throw new Error('not used');
    },
    guides: () => [],
    conversationId: () => 'c1',
    knownIds,
  });
  return { tool: list.find((t) => t.name === 'update_core_memory')!, repo, revisions, suggested };
}

describe('update_core_memory', () => {
  it('is a write the assistant applies without a card', async () => {
    const { tool } = tools(['AGENT']);
    expect(tool.kind).toBe('write');
    expect(await tool.autoApply!({ scope: 'me', text: 'x', reason: 'r' })).toBe(true);
  });

  it("writes the person's own core for scope me, with the conversation on the revision", async () => {
    const { tool, repo, revisions } = tools(['AGENT']);
    await tool.run({ scope: 'me', text: 'Short answers.', reason: 'asked' });
    expect((await repo.readCore('u1')).text).toBe('Short answers.');
    expect(revisions[0]).toMatchObject({ target: 'core:u1', authorKind: 'assistant', authorId: 'u1', conversationId: 'c1', reason: 'asked' });
  });

  it('turns a store memory change without Settings: Agent into a suggestion', async () => {
    const { tool, repo, suggested } = tools(['AGENT']);
    expect(await tool.run({ scope: 'store', text: 'USD', reason: 'r' })).toEqual({ status: 'suggested', note: SUGGESTED_NOTE });
    expect((await repo.readCore('store')).text).toBe('');
    expect(suggested).toEqual([{ op: { kind: 'core.replace', scope: 'store', text: 'USD' }, author: expect.objectContaining({ userId: 'u1', reason: 'r' }) }]);
  });

  it('refuses store text that names a known funnel or page', async () => {
    const id = 'cmw360iux0000psp794h7zixv';
    const knownIds = vi.fn(async (ids: string[]) => new Set(ids.filter((x) => x === id)));
    const { tool, repo } = tools(['AGENT', 'SETTINGS_AGENT'], knownIds);
    await expect(tool.run({ scope: 'store', text: `Main funnel is ${id}.`, reason: 'r' })).rejects.toThrow(STORE_NAMES_ENTITY_ERROR);
    expect(STORE_NAMES_ENTITY_ERROR).toBe('Store memory must not name funnels or pages. Use a note scoped to that funnel or page instead.');
    expect(knownIds).toHaveBeenCalledWith([id]);
    expect((await repo.readCore('store')).text).toBe('');
    await tool.run({ scope: 'store', text: 'Reports in USD.', reason: 'r' });
    expect((await repo.readCore('store')).text).toBe('Reports in USD.');
  });

  it('refuses text over the limit', async () => {
    const { tool } = tools(['AGENT']);
    await expect(tool.run({ scope: 'me', text: 'x'.repeat(PERSONAL_CORE_MAX + 1), reason: 'r' })).rejects.toThrow('limited to');
  });

  it('previews the before and after text, cut to 300 characters', async () => {
    const { tool } = tools(['AGENT']);
    await tool.run({ scope: 'me', text: 'Old.', reason: 'r' });
    const preview = await tool.preview!({ scope: 'me', text: 'y'.repeat(400), reason: 'r' });
    expect(preview.changes[0]).toMatchObject({ field: 'Before', before: 'Old.' });
    expect(preview.changes[1]!.after).toHaveLength(301);
  });
});

describe('note tools', () => {
  const viewerFor = (p: Principal): NoteViewer => ({
    principal: p,
    visible: { all: false, funnelIds: ['f1'] },
    canSeeGoal: async () => true,
    canSeeWatch: async () => true,
    pageFunnelIds: async () => ['f1'],
    funnelExists: async () => true,
    ownsTask: async (scope) => scope.id === 'mine',
  });

  function noteTools(features: string[], knownIds = async (_ids: string[]) => new Set<string>()) {
    const db = makeMemoryDb();
    const notes = new NoteRepository(db);
    const p = principal(features);
    const suggestions = new MemorySuggestions(db, { memory: new MemoryRepository(db), notes });
    const list = memoryAgentTools({
      suggestions: () => suggestions,
      principal: p,
      visible: { all: false, funnelIds: ['f1'] },
      repository: () => new MemoryRepository(db),
      notes: () => notes,
      viewer: () => viewerFor(p),
      guides: () => [{ key: 'overview', title: 'Overview', summary: 'Map', body: 'How the admin is laid out.' }],
      conversationId: () => 'c1',
      knownIds,
    });
    const tool = (name: string) => list.find((t) => t.name === name)!;
    return { db, notes, tool };
  }
  const by = { kind: 'person' as const, userId: 'u9' };

  it('read_note returns a visible note body and marks it read', async () => {
    const { notes, tool } = noteTools(['AGENT']);
    const note = await notes.create({ title: 'Main funnel', summary: 's', body: 'SXM joint', scope: { type: 'funnel', id: 'f1' }, source: 'person' }, by);
    expect(tool('read_note').kind).toBe('read');
    expect(await tool('read_note').run({ id: note.id })).toMatchObject({ id: note.id, title: 'Main funnel', body: 'SXM joint' });
    expect((await notes.get(note.id))!.lastReadAt).not.toBeNull();
  });

  it('read_note on a note the viewer cannot see is not found', async () => {
    const { notes, tool } = noteTools(['AGENT']);
    const note = await notes.create({ title: 'Hidden', summary: 's', body: 'b', scope: { type: 'funnel', id: 'f2' }, source: 'person' }, by);
    await expect(tool('read_note').run({ id: note.id })).rejects.toThrow(new ToolAccessError());
    await expect(tool('read_note').run({ id: 'missing' })).rejects.toThrow(new ToolAccessError());
  });

  it('read_note reads a built-in guide by its guide: id', async () => {
    const { tool } = noteTools(['AGENT']);
    expect(await tool('read_note').run({ id: 'guide:overview' })).toMatchObject({ id: 'guide:overview', body: 'How the admin is laid out.' });
    await expect(tool('read_note').run({ id: 'guide:nope' })).rejects.toThrow(new ToolAccessError());
  });

  it('list_notes leaves out notes the viewer cannot see', async () => {
    const { notes, tool } = noteTools(['AGENT']);
    await notes.create({ title: 'Seen', summary: 's', body: 'b', scope: { type: 'funnel', id: 'f1' }, source: 'person' }, by);
    await notes.create({ title: 'Unseen', summary: 's', body: 'b', scope: { type: 'funnel', id: 'f2' }, source: 'person' }, by);
    const out = (await tool('list_notes').run({})) as { notes: Array<{ title: string }> };
    expect(out.notes.map((n) => n.title)).toEqual(['Seen']);
  });

  it('a store note that names a funnel or page is refused, even for Settings: Agent, on save and on update', async () => {
    const funnelId = 'cfunnelid0000000000000001';
    const { notes, tool } = noteTools(['AGENT', 'SETTINGS_AGENT'], async (ids) => new Set(ids.filter((id) => id === funnelId)));
    const save = { title: 'Focus', summary: 'Where to look', body: `Focus on funnel ${funnelId}.`, scope: { type: 'store' }, reason: 'asked' };
    await expect(tool('save_note').run(save)).rejects.toThrow(STORE_NOTE_NAMES_ENTITY_ERROR);
    const note = await notes.create({ title: 'Focus', summary: 's', body: 'b', scope: { type: 'store' }, source: 'person' }, by);
    await expect(tool('update_note').run({ id: note.id, body: `See ${funnelId}`, reason: 'r' })).rejects.toThrow(STORE_NOTE_NAMES_ENTITY_ERROR);
    expect((await tool('save_note').run({ ...save, scope: { type: 'funnel', id: 'f1' } })) as object).toHaveProperty('id');
  });

  it("a note on someone else's goal or watch is a suggestion unless you own it or have Settings: Agent", async () => {
    const { db, tool } = noteTools(['AGENT', 'AGENT_WATCHES']);
    const base = { title: 'Rule', summary: 's', body: 'Pause ads when CPA > 1.', reason: 'asked' };
    expect(await tool('save_note').run({ ...base, scope: { type: 'goal', id: 'theirs' } })).toMatchObject({ status: 'suggested' });
    expect(await tool('save_note').run({ ...base, scope: { type: 'watch', id: 'theirs' } })).toMatchObject({ status: 'suggested' });
    expect(await tool('save_note').run({ ...base, scope: { type: 'goal', id: 'mine' } })).toHaveProperty('id');
    expect(db.agentNote.rows.map((r: any) => r.scopeId)).toEqual(['mine']);
    const admin = noteTools(['AGENT', 'AGENT_WATCHES', 'SETTINGS_AGENT']);
    expect(await admin.tool('save_note').run({ ...base, scope: { type: 'goal', id: 'theirs' } })).toHaveProperty('id');
  });

  it('save_note writes a scoped note as the assistant, applied without a card', async () => {
    const { db, tool } = noteTools(['AGENT']);
    const save = tool('save_note');
    expect(save.kind).toBe('write');
    expect(await save.autoApply!({})).toBe(true);
    const out = (await save.run({ title: 'Main funnel', summary: 'SXM', body: 'Main funnel is SXM.', scope: { type: 'funnel', id: 'f1' }, reason: 'asked' })) as { id: string };
    expect(db.agentNote.rows[0]).toMatchObject({ id: out.id, scopeType: 'funnel', scopeId: 'f1', source: 'assistant', createdById: 'u1' });
    expect(db.agentMemoryRevision.rows[0]).toMatchObject({ authorKind: 'assistant', conversationId: 'c1', reason: 'asked' });
  });

  it('save_note refuses a funnel the person cannot see', async () => {
    const { db, tool } = noteTools(['AGENT']);
    await expect(tool('save_note').run({ title: 't', summary: 's', body: 'b', scope: { type: 'funnel', id: 'f2' }, reason: 'r' })).rejects.toThrow(new ToolAccessError());
    expect(db.agentNote.rows).toHaveLength(0);
  });

  it('a member saving or archiving a store note makes suggestions, not changes', async () => {
    const { db, notes, tool } = noteTools(['AGENT']);
    const out = await tool('save_note').run({ title: 'Rule', summary: 's', body: 'b', scope: { type: 'store' }, reason: 'r' });
    expect(out).toEqual({ status: 'suggested', note: SUGGESTED_NOTE });
    expect(db.agentNote.rows).toHaveLength(0);
    const existing = await notes.create({ title: 'Old', summary: 's', body: 'b', scope: { type: 'store' }, source: 'person' }, by);
    expect(await tool('archive_note').run({ id: existing.id, reason: 'r' })).toEqual({ status: 'suggested', note: SUGGESTED_NOTE });
    expect((await notes.get(existing.id))!.archivedAt).toBeNull();
    expect(db.agentMemorySuggestion.rows.map((r: any) => r.op.kind)).toEqual(['note.save', 'note.archive']);
  });

  it('with Settings: Agent a store note is saved directly', async () => {
    const { db, tool } = noteTools(['AGENT', 'SETTINGS_AGENT']);
    await tool('save_note').run({ title: 'Rule', summary: 's', body: 'b', scope: { type: 'store' }, reason: 'r' });
    expect(db.agentNote.rows).toHaveLength(1);
    expect(db.agentMemorySuggestion.rows).toHaveLength(0);
  });

  it('update_note and archive_note change a visible note and keep a revision each', async () => {
    const { notes, db, tool } = noteTools(['AGENT']);
    const note = await notes.create({ title: 'T', summary: 's', body: 'old', scope: { type: 'funnel', id: 'f1' }, source: 'person' }, by);
    await tool('update_note').run({ id: note.id, body: 'new', reason: 'fix' });
    expect((await notes.get(note.id))!.body).toBe('new');
    await tool('archive_note').run({ id: note.id, reason: 'done' });
    expect((await notes.get(note.id))!.archivedAt).not.toBeNull();
    expect(db.agentMemoryRevision.rows.map((r: any) => r.reason)).toEqual([null, 'fix', 'done']);
  });
});
