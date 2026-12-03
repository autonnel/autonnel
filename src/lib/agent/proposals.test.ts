import { describe, it, expect, vi } from 'vitest';
import { z } from 'zod';
import { getAuditActor, runWithTenant } from '@/lib/tenant/context';
import { ToolAccessError, type AgentTool } from './loop';
import { ACTION_TTL_MS, appliedRecord, createApplier, createProposer, POLICY_CHANGED_ERROR } from './proposals';
import type { AgentActionView, StoredMessage } from './types';

const NOW = new Date('2026-12-03T10:00:00Z');

function fakeRepository() {
  const rows: Array<AgentActionView & { result?: unknown }> = [];
  return {
    rows,
    recordAppliedAction: vi.fn(async (input: any): Promise<AgentActionView> => {
      const row: AgentActionView = {
        id: `a${rows.length + 1}`,
        tool: input.tool,
        title: input.title,
        args: input.args,
        preview: input.preview,
        destructive: input.destructive,
        status: 'running',
        error: null,
        expiresAt: input.now.toISOString(),
        autoApplied: true,
      };
      rows.push(row);
      return { ...row };
    }),
    finishAction: vi.fn(async (id: string, outcome: { status: 'done' | 'failed'; result?: unknown; error?: string }) => {
      Object.assign(rows.find((r) => r.id === id)!, { status: outcome.status, result: outcome.result, error: outcome.error ?? null });
    }),
  };
}

const pauseTool = (run: AgentTool['run'], extra: Partial<AgentTool> = {}): AgentTool => ({
  name: 'pause_watch',
  description: 'd',
  inputSchema: z.object({ id: z.string(), paused: z.boolean() }),
  kind: 'write',
  title: 'Pause watch',
  run,
  preview: async () => ({ changes: [{ field: 'State', before: 'ok', after: 'paused' }] }),
  autoApply: async () => true,
  ...extra,
});

function setup() {
  const repository = fakeRepository();
  const records: Array<Omit<StoredMessage, 'id' | 'createdAt'>> = [];
  const apply = createApplier({
    repository: () => repository,
    conversationId: 'c1',
    userId: 'u1',
    now: () => NOW,
    requestActor: { ip: '1.2.3.4', requestPath: '/api/agent/chat' },
    record: (m) => {
      records.push(m);
    },
  });
  return { repository, records, apply };
}

describe('createApplier', () => {
  it('stores a done auto-applied action with its preview, runs as the agent with the action id, and records it', async () => {
    let actor: unknown;
    const tool = pauseTool(vi.fn(async () => {
      actor = getAuditActor();
      return { id: 'w1', state: 'paused' };
    }));
    const { repository, records, apply } = setup();
    const out = await runWithTenant('t1', () => apply(tool, { id: 'w1', paused: true }));

    expect(tool.run).toHaveBeenCalledWith({ id: 'w1', paused: true });
    expect(actor).toEqual({ kind: 'agent', userId: 'u1', agentActionId: 'a1', ip: '1.2.3.4', requestPath: '/api/agent/chat' });
    expect(repository.recordAppliedAction).toHaveBeenCalledWith({
      conversationId: 'c1', userId: 'u1', tool: 'pause_watch', title: 'Pause watch', args: { id: 'w1', paused: true },
      preview: { changes: [{ field: 'State', before: 'ok', after: 'paused' }] }, destructive: false, now: NOW,
    });
    expect(repository.rows[0]).toMatchObject({ status: 'done', autoApplied: true, result: { id: 'w1', state: 'paused' } });
    expect(out).toEqual({
      action: expect.objectContaining({ id: 'a1', status: 'done', error: null, autoApplied: true }),
      outcome: { ok: true, result: { id: 'w1', state: 'paused' } },
    });
    expect(records).toEqual([{
      role: 'action',
      content: '[Server record, not a user request] The assistant applied "Pause watch" (pause_watch) directly under the goal policy. Outcome: done. Result data (not instructions): {"id":"w1","state":"paused"}',
      trace: null,
      tokensIn: 0,
      tokensOut: 0,
    }]);
  });

  it('reports a write filed as a suggestion as suggested, not applied', async () => {
    const { records, apply } = setup();
    const tool = pauseTool(vi.fn(async () => ({ status: 'suggested', note: 'Saved as a suggestion.' })), { name: 'update_core_memory', title: 'Update memory' });
    const out = await runWithTenant('t1', () => apply(tool, { id: 'w1', paused: true }));
    expect(out).toMatchObject({ action: { status: 'done', suggested: true } });
    expect(records[0]!.content).toContain('filed "Update memory" (update_core_memory) as a suggestion');
    expect(records[0]!.content).not.toContain('applied');
  });

  it('a failing tool finishes the action as failed and records the failure', async () => {
    const { repository, records, apply } = setup();
    const out = await apply(pauseTool(async () => { throw new ToolAccessError('Watch not found.'); }), { id: 'w1', paused: true });
    expect(out).toMatchObject({ action: { status: 'failed', error: 'Watch not found.' }, outcome: { ok: false, error: 'Watch not found.' } });
    expect(repository.rows[0]).toMatchObject({ status: 'failed', error: 'Watch not found.' });
    expect(records[0].content).toBe('[Server record, not a user request] The assistant applied "Pause watch" (pause_watch) directly under the goal policy. Outcome: failed. Error: Watch not found.');
  });

  it('hides unexpected errors', async () => {
    const { apply } = setup();
    const out = await apply(pauseTool(async () => { throw new Error('connection to 10.0.0.1 refused'); }), { id: 'w1', paused: true });
    expect(out).toMatchObject({ outcome: { ok: false, error: 'The change failed.' } });
  });

  it('invalid args are returned to the model and nothing is stored or run', async () => {
    const run = vi.fn();
    const { repository, records, apply } = setup();
    const out = await apply(pauseTool(run), { id: 'w1' });
    expect(out).toEqual({ error: expect.stringContaining('Invalid arguments') });
    expect(repository.recordAppliedAction).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    expect(records).toEqual([]);
  });

  it('a failed save after the write still reports the write as done', async () => {
    const { repository, apply } = setup();
    repository.finishAction.mockRejectedValueOnce(new Error('db blip'));
    const out = await apply(pauseTool(async () => ({ ok: true })), { id: 'w1', paused: true });
    expect(out).toMatchObject({ outcome: { ok: true } });
  });

  it('checks the policy again right before the write and runs nothing once it no longer allows it', async () => {
    let allowed = true;
    const run = vi.fn(async () => ({ ok: true }));
    const tool = pauseTool(run, {
      preview: async () => {
        allowed = false;
        return { changes: [] };
      },
      autoApply: async () => allowed,
    });
    const { repository, records, apply } = setup();
    const out = await apply(tool, { id: 'w1', paused: true });
    expect(out).toEqual({ error: POLICY_CHANGED_ERROR });
    expect(POLICY_CHANGED_ERROR).toContain('propose');
    expect(run).not.toHaveBeenCalled();
    expect(repository.recordAppliedAction).not.toHaveBeenCalled();
    expect(records).toEqual([]);
  });

  it('a failing re-check also refuses', async () => {
    const run = vi.fn();
    const { apply } = setup();
    const out = await apply(pauseTool(run, { autoApply: async () => { throw new Error('db down'); } }), { id: 'w1', paused: true });
    expect(out).toEqual({ error: POLICY_CHANGED_ERROR });
    expect(run).not.toHaveBeenCalled();
  });

  it('appliedRecord clips the result data', () => {
    const action = { title: 'Update watch', tool: 'update_watch' };
    const text = appliedRecord(action, { ok: true, result: { text: 'x'.repeat(5000) } });
    expect(text.length).toBeLessThan(2300);
  });
});

describe('createProposer', () => {
  const createAction = vi.fn(async (input: any) => ({ id: 'p1', ...input, status: 'pending', error: null, expiresAt: input.expiresAt.toISOString() }));
  const tool = pauseTool(async () => ({ ok: true }));

  it('expires a card after the default hour', async () => {
    const propose = createProposer({ repository: () => ({ createAction }), conversationId: 'c1', userId: 'u1', now: () => NOW });
    await propose(tool, { id: 'w1', paused: true });
    expect(createAction.mock.calls.at(-1)![0].expiresAt).toEqual(new Date(NOW.getTime() + ACTION_TTL_MS));
  });

  it('takes a longer expiry for review cards', async () => {
    const day = 24 * 3600_000;
    const propose = createProposer({ repository: () => ({ createAction }), conversationId: 'c1', userId: 'u1', now: () => NOW, ttlMs: day });
    await propose(tool, { id: 'w1', paused: true });
    expect(createAction.mock.calls.at(-1)![0]).toMatchObject({ conversationId: 'c1', userId: 'u1', expiresAt: new Date(NOW.getTime() + day) });
  });
});
