import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ db: null as any }));
vi.mock('@/lib/agent/memory/notes', async (orig) => {
  const mod = await orig<typeof import('@/lib/agent/memory/notes')>();
  return { ...mod, makeNoteRepository: () => new mod.NoteRepository(h.db) };
});
vi.mock('@/lib/agent/memory/repository', async (orig) => {
  const mod = await orig<typeof import('@/lib/agent/memory/repository')>();
  return { ...mod, makeMemoryRepository: () => new mod.MemoryRepository(h.db) };
});
vi.mock('@/lib/agent/memory/suggestions', async (orig) => {
  const mod = await orig<typeof import('@/lib/agent/memory/suggestions')>();
  const { NoteRepository } = await import('@/lib/agent/memory/notes');
  const { MemoryRepository } = await import('@/lib/agent/memory/repository');
  return { ...mod, makeMemorySuggestions: () => new mod.MemorySuggestions(h.db, { memory: new MemoryRepository(h.db), notes: new NoteRepository(h.db) }) };
});
vi.mock('@/lib/agent/memory/viewer', () => ({
  makeNoteViewer: (principal: any, visible: any) => ({
    principal,
    visible,
    canSeeGoal: async (id: string) => (id === 'gone' ? null : id === 'g1'),
    canSeeWatch: async (id: string) => id === 'w1',
    pageFunnelIds: async () => [],
    funnelExists: async () => true,
    ownsTask: async () => true,
  }),
}));
vi.mock('@/lib/policy/visible-funnels', () => ({ resolveVisibleFunnels: async () => ({ all: false, funnelIds: ['f1'] }) }));
vi.mock('@/lib/agent/memory/authors', () => ({ withAuthorNames: async (r: unknown) => r, suggestionAuthorNames: async (r: any[]) => r.map((x) => ({ ...x, authorName: null })) }));

import { makeMemoryDb } from '@/lib/agent/memory/memory.fixtures';
import { runWithContext } from '@/modules/identity/infra/als-tenant-context';
import { PermissionSet } from '@/modules/identity/domain/permission-set';
import { toFeatureKey } from '@/modules/identity/domain/feature-key';
import { NoteRepository } from '@/lib/agent/memory/notes';
import { MemorySuggestions } from '@/lib/agent/memory/suggestions';
import { MemoryRepository } from '@/lib/agent/memory/repository';
import { GET as LIST, POST as CREATE } from './notes';
import { GET as ONE, PUT as EDIT, DELETE as ARCHIVE } from './notes/[id]';
import { GET as SUGGESTIONS } from './suggestions';
import { POST as DECIDE } from './suggestions/[id]';
import { GET as REVISIONS } from './revisions';
import { POST as RESTORE } from './revisions/[id]/restore';

const ctx = (method: string, url: string, body?: unknown, params: Record<string, string> = {}) =>
  ({
    request: new Request(`http://test${url}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    params,
    locals: {},
  }) as never;

const as = async (features: string[], fn: () => Response | Promise<Response>, userId = 'u1') =>
  (await runWithContext(
    {
      tenantId: 'default',
      principal: { kind: 'user', userId, tenantId: 'default', permissions: PermissionSet.of(features.map(toFeatureKey)) } as never,
    },
    async () => fn(),
  )) as Response;

const ADMIN = ['AGENT', 'SETTINGS_AGENT'];
const by = { kind: 'person' as const, userId: 'u9' };
let notes: NoteRepository;

beforeEach(() => {
  h.db = makeMemoryDb();
  notes = new NoteRepository(h.db);
});

describe('notes routes', () => {
  it('need Settings: Agent for the store list and for writes', async () => {
    expect((await as(['AGENT'], () => LIST(ctx('GET', '/api/settings/agent-memory/notes')))).status).toBe(403);
    expect((await as(['AGENT'], () => CREATE(ctx('POST', '/api/settings/agent-memory/notes', { title: 't', summary: 's', body: 'b', scope: { type: 'store' } })))).status).toBe(403);
  });

  it('lets a member list the notes of a goal they can see, and nothing else', async () => {
    await notes.create({ title: 'Goal note', summary: 's', body: 'GOAL BODY', scope: { type: 'goal', id: 'g1' }, source: 'person' }, by);
    const mine = await as(['AGENT'], () => LIST(ctx('GET', '/api/settings/agent-memory/notes?scope=goal:g1')));
    expect(mine.status).toBe(200);
    expect(((await mine.json()) as any).notes.map((n: any) => n.body)).toEqual(['GOAL BODY']);
    expect((await as(['AGENT'], () => LIST(ctx('GET', '/api/settings/agent-memory/notes?scope=goal:g2')))).status).toBe(403);
    expect((await as(['AGENT'], () => LIST(ctx('GET', '/api/settings/agent-memory/notes?scope=funnel:f1')))).status).toBe(403);
  });

  it('lists only visible notes and returns 404 for a hidden one', async () => {
    const seen = await notes.create({ title: 'Seen', summary: 's', body: 'b', scope: { type: 'funnel', id: 'f1' }, source: 'person' }, by);
    const hidden = await notes.create({ title: 'Hidden', summary: 's', body: 'b', scope: { type: 'funnel', id: 'f2' }, source: 'person' }, by);
    const list = (await (await as(ADMIN, () => LIST(ctx('GET', '/api/settings/agent-memory/notes')))).json()) as any;
    expect(list.notes.map((n: any) => n.id)).toEqual([seen.id]);
    expect((await as(ADMIN, () => ONE(ctx('GET', '/x', undefined, { id: hidden.id })))).status).toBe(404);
    expect((await as(ADMIN, () => EDIT(ctx('PUT', '/x', { body: 'x' }, { id: hidden.id })))).status).toBe(404);
    expect((await as(ADMIN, () => REVISIONS(ctx('GET', `/api/settings/agent-memory/revisions?target=note:${hidden.id}`)))).status).toBe(404);
  });

  it('creates, edits and archives as a person, and archived notes list separately', async () => {
    const res = await as(ADMIN, () => CREATE(ctx('POST', '/x', { title: 'Rule', summary: 'one line', body: 'Body', scope: { type: 'store' } })));
    expect(res.status).toBe(200);
    const { note } = (await res.json()) as any;
    expect(note).toMatchObject({ title: 'Rule', source: 'person' });
    await as(ADMIN, () => EDIT(ctx('PUT', '/x', { body: 'New body' }, { id: note.id })));
    expect((await notes.get(note.id))!.body).toBe('New body');
    await as(ADMIN, () => ARCHIVE(ctx('DELETE', '/x', undefined, { id: note.id })));
    const active = (await (await as(ADMIN, () => LIST(ctx('GET', '/x')))).json()) as any;
    const archived = (await (await as(ADMIN, () => LIST(ctx('GET', '/x?archived=1')))).json()) as any;
    expect(active.notes).toEqual([]);
    expect(archived.notes.map((n: any) => n.id)).toEqual([note.id]);
    await as(ADMIN, () => EDIT(ctx('PUT', '/x', { archived: false }, { id: note.id })));
    expect((await notes.get(note.id))!.archivedAt).toBeNull();
  });

  it('restores a note revision', async () => {
    const note = await notes.create({ title: 'T', summary: 's', body: 'v1', scope: { type: 'store' }, source: 'person' }, by);
    await notes.update(note.id, { body: 'v2' }, by);
    const list = (await (await as(ADMIN, () => REVISIONS(ctx('GET', `/x?target=note:${note.id}`)))).json()) as any;
    expect(list.revisions).toHaveLength(2);
    const res = await as(ADMIN, () => RESTORE(ctx('POST', '/x', null, { id: list.revisions[0].id })));
    expect(res.status).toBe(200);
    expect((await notes.get(note.id))!.body).toBe('v1');
  });
});

describe('suggestion routes', () => {
  it('lists pending suggestions and accepting one applies it', async () => {
    const suggestions = new MemorySuggestions(h.db, { memory: new MemoryRepository(h.db), notes });
    const { id } = await suggestions.suggest(
      { kind: 'note.save', title: 'Rovina', summary: 'hands off', body: 'b', scope: { type: 'store' } },
      { kind: 'assistant', userId: 'u2', reason: 'asked' },
    );
    expect((await as(['AGENT'], () => SUGGESTIONS(ctx('GET', '/x')))).status).toBe(403);
    const list = (await (await as(ADMIN, () => SUGGESTIONS(ctx('GET', '/x')))).json()) as any;
    expect(list.suggestions.map((s: any) => s.id)).toEqual([id]);
    const res = await as(ADMIN, () => DECIDE(ctx('POST', '/x', { decision: 'accept' }, { id })));
    expect(res.status).toBe(200);
    expect(h.db.agentNote.rows.map((r: any) => r.title)).toEqual(['Rovina']);
    const again = await as(ADMIN, () => DECIDE(ctx('POST', '/x', { decision: 'dismiss' }, { id })));
    expect(again.status).toBe(409);
  });
});
