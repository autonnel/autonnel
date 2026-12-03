import { describe, it, expect } from 'vitest';
import { PermissionSet } from '@/modules/shared-kernel/permission-set';
import { composeAgentMemory, TASK_NOTES_MAX_BYTES, withTaskNotes } from './context';
import { MemoryRepository } from './repository';
import { NoteRepository, type NoteViewer } from './notes';
import { makeMemoryDb } from './memory.fixtures';

const principal = { kind: 'user' as const, userId: 'u1', tenantId: 't1', permissions: PermissionSet.of([]) };
const viewer = (): NoteViewer => ({
  principal,
  visible: { all: true },
  canSeeGoal: async (id) => id === 'g1',
  canSeeWatch: async (id) => id === 'w1',
  pageFunnelIds: async () => [],
  funnelExists: async () => true,
  ownsTask: async () => true,
});
const by = { kind: 'person' as const, userId: 'u9' };

async function setup() {
  const db = makeMemoryDb();
  const memory = new MemoryRepository(db);
  const notes = new NoteRepository(db);
  await memory.writeCore('store', 'Reports in USD.', by);
  await memory.writeCore('u1', 'Short answers.', by);
  await notes.create({ title: 'Store rule', summary: 'Rovina hands off', body: 'Never touch Rovina.', scope: { type: 'store' }, source: 'person' }, by);
  await notes.create({ title: 'Watch context', summary: 'Why this watch', body: 'WATCH NOTE BODY', scope: { type: 'watch', id: 'w1' }, source: 'person' }, by);
  await notes.create({ title: 'Goal context', summary: 'What the goal is for', body: 'GOAL NOTE BODY', scope: { type: 'goal', id: 'g1' }, source: 'person' }, by);
  await notes.create({ title: 'Other goal', summary: 'not mine', body: 'SECRET', scope: { type: 'goal', id: 'g2' }, source: 'person' }, by);
  const deps = { memory, notes, viewer: viewer(), guides: [{ key: 'overview', title: 'Overview', summary: 'Map', body: '' }] };
  return { deps, notes };
}

describe('composeAgentMemory', () => {
  it('reads both cores and puts the watch note first in the index for an investigation', async () => {
    const { deps } = await setup();
    const out = await composeAgentMemory({ principal, visible: { all: true }, taskScopes: [{ type: 'watch', id: 'w1' }] }, deps);
    expect(out.store).toBe('Reports in USD.');
    expect(out.personal).toBe('Short answers.');
    const lines = out.index!.split('\n');
    expect(lines[1]).toMatch(/· Watch context · Why this watch$/);
    expect(lines[2]).toBe('guide:overview · Overview · Map');
    expect(out.index).toContain('Store rule');
    expect(out.index).not.toContain('Other goal');
    expect(out.taskNotes).toContain('WATCH NOTE BODY');
    expect(out.taskNotes).not.toContain('GOAL NOTE BODY');
  });

  it('checks visibility only for task notes, never for other scoped notes the index does not show', async () => {
    const { deps, notes } = await setup();
    for (let i = 0; i < 5; i++) await notes.create({ title: `F${i}`, summary: 's', body: 'b', scope: { type: 'funnel', id: `f${i}` }, source: 'person' }, by);
    const calls: string[] = [];
    const v = deps.viewer;
    deps.viewer = { ...v, canSeeGoal: async (id) => (calls.push(`goal:${id}`), v.canSeeGoal(id)), funnelExists: async (id) => (calls.push(`funnel:${id}`), v.funnelExists(id)), pageFunnelIds: async (id) => (calls.push(`page:${id}`), v.pageFunnelIds(id)) };
    const out = await composeAgentMemory({ principal, visible: { all: true }, taskScopes: [{ type: 'watch', id: 'w1' }] }, deps);
    expect(calls).toEqual([]);
    expect(out.index).toContain('Store rule');
    expect(out.index).not.toContain('F0');
  });

  it('loads the goal note bodies for a review and never a note the owner cannot see', async () => {
    const { deps } = await setup();
    const out = await composeAgentMemory({ principal, visible: { all: true }, taskScopes: [{ type: 'goal', id: 'g1' }, { type: 'goal', id: 'g2' }] }, deps);
    expect(out.taskNotes).toContain('GOAL NOTE BODY');
    expect(out.taskNotes).not.toContain('SECRET');
  });

  it('keeps auto-loaded notes within 8 KB', async () => {
    const { deps, notes } = await setup();
    for (let i = 0; i < 3; i++) {
      await notes.create({ title: `Big ${i}`, summary: 's', body: 'x'.repeat(4000), scope: { type: 'goal', id: 'g1' }, source: 'person' }, by);
    }
    const out = await composeAgentMemory({ principal, visible: { all: true }, taskScopes: [{ type: 'goal', id: 'g1' }] }, deps);
    expect(new TextEncoder().encode(out.taskNotes).length).toBeLessThanOrEqual(TASK_NOTES_MAX_BYTES + 200);
    expect(TASK_NOTES_MAX_BYTES).toBe(8 * 1024);
  });

  it('chat in a funnel lists that funnel note first but does not load its body', async () => {
    const { deps, notes } = await setup();
    await notes.create({ title: 'Funnel fact', summary: 'SXM is main', body: 'FUNNEL BODY', scope: { type: 'funnel', id: 'f1' }, source: 'person' }, by);
    const out = await composeAgentMemory({ principal, visible: { all: true }, taskScopes: [{ type: 'funnel', id: 'f1' }] }, deps);
    expect(out.index!.split('\n')[1]).toMatch(/Funnel fact/);
    expect(out.taskNotes).toBe('');
  });
});

describe('withTaskNotes', () => {
  it('adds the notes under a heading, or leaves the message alone', () => {
    expect(withTaskNotes('Go.', '')).toBe('Go.');
    expect(withTaskNotes('Go.', 'BODY')).toBe('Go.\n\nNotes for this task:\nBODY');
  });
});
