import { describe, it, expect, vi } from 'vitest';
import { AgentRepository } from './repository';

function makeActionStore(seed: any[] = []) {
  const rows = seed.map((r) => ({ ...r }));
  const match = (r: any, w: any) =>
    Object.entries(w).every(([k, v]: [string, any]) =>
      v && typeof v === 'object' && 'gt' in v ? r[k] > v.gt : r[k] === v,
    );
  return {
    rows,
    findFirst: vi.fn(async ({ where }: any) => rows.find((r) => match(r, where)) ?? null),
    findMany: vi.fn(async ({ where }: any) => rows.filter((r) => match(r, where))),
    create: vi.fn(async ({ data }: any) => {
      const row = { id: `a${rows.length + 1}`, error: null, ...data };
      rows.push(row);
      return row;
    }),
    update: vi.fn(async ({ where, data }: any) => {
      const row = rows.find((r) => r.id === where.id);
      Object.assign(row, data);
      return row;
    }),
    updateMany: vi.fn(async ({ where, data }: any) => {
      const hit = rows.filter((r) => match(r, where));
      hit.forEach((r) => Object.assign(r, data));
      return { count: hit.length };
    }),
  };
}

const action = (over: Record<string, any> = {}) => ({
  id: 'a1',
  conversationId: 'c1',
  userId: 'u1',
  tool: 't',
  title: 'T',
  args: {},
  preview: null,
  destructive: false,
  status: 'pending',
  error: null,
  expiresAt: new Date('2026-12-02T12:00:00Z'),
  ...over,
});

function makeDb(overrides: Record<string, any> = {}) {
  return {
    agentConversation: {
      create: vi.fn(async ({ data }: any) => ({ id: 'c1', ...data })),
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
      update: vi.fn(async () => ({})),
      deleteMany: vi.fn(async () => ({ count: 1 })),
    },
    agentMessage: { createMany: vi.fn(async () => ({ count: 0 })) },
    agentUsage: {
      upsert: vi.fn(async () => ({})),
      aggregate: vi.fn(async () => ({ _sum: { turns: null, tokensIn: null, tokensOut: null } })),
    },
    $transaction: vi.fn(async (ops: any[]) => Promise.all(ops)),
    ...overrides,
  };
}

describe('AgentRepository', () => {
  it('getConversation returns null for another user\'s conversation', async () => {
    const db = makeDb();
    const repo = new AgentRepository(db as any);
    expect(await repo.getConversation('u1', 'c9')).toBeNull();
    expect(db.agentConversation.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'c9', userId: 'u1' } }),
    );
  });

  it('getConversation returns the origin', async () => {
    const db = makeDb();
    db.agentConversation.findFirst.mockResolvedValueOnce({ id: 'c1', title: 'Alert', context: null, origin: 'alert', messages: [] } as any);
    const repo = new AgentRepository(db as any);
    expect(await repo.getConversation('u1', 'c1')).toMatchObject({ origin: 'alert' });
  });

  it('deleteConversation is scoped to the user', async () => {
    const db = makeDb();
    const repo = new AgentRepository(db as any);
    expect(await repo.deleteConversation('u1', 'c1')).toBe(true);
    expect(db.agentConversation.deleteMany).toHaveBeenCalledWith({ where: { id: 'c1', userId: 'u1' } });
    db.agentConversation.deleteMany.mockResolvedValueOnce({ count: 0 });
    expect(await repo.deleteConversation('u2', 'c1')).toBe(false);
  });

  it('appendMessages bumps updatedAt', async () => {
    const db = makeDb();
    const repo = new AgentRepository(db as any);
    await repo.appendMessages('c1', [
      { role: 'user', content: 'hi', trace: null, tokensIn: 0, tokensOut: 0 },
      { role: 'assistant', content: 'yo', trace: [{ toolName: 't', ok: true, summary: 's', ms: 1 }], tokensIn: 3, tokensOut: 4 },
    ]);
    const arg = (db.agentMessage.createMany.mock.calls[0] as any[])[0];
    expect(arg.data).toHaveLength(2);
    expect(arg.data[0]).toMatchObject({ conversationId: 'c1', role: 'user', content: 'hi' });
    const upd = (db.agentConversation.update.mock.calls[0] as any[])[0];
    expect(upd.where).toEqual({ id: 'c1' });
    expect(upd.data.updatedAt).toBeInstanceOf(Date);
  });

  it('recordUsage upserts on (tenantId, day, source) and increments', async () => {
    const db = makeDb();
    const repo = new AgentRepository(db as any);
    await repo.recordUsage({ day: '2026-12-01', source: 'tenant', tokensIn: 10, tokensOut: 5 });
    const arg = (db.agentUsage.upsert.mock.calls[0] as any[])[0];
    const key = arg.where.tenantId_day_source;
    expect(key.source).toBe('tenant');
    expect(key.day).toEqual(new Date('2026-12-01T00:00:00.000Z'));
    expect(typeof key.tenantId).toBe('string');
    expect(arg.update).toEqual({ turns: { increment: 1 }, tokensIn: { increment: 10 }, tokensOut: { increment: 5 } });
    expect(arg.create).toMatchObject({ source: 'tenant', turns: 1, tokensIn: 10, tokensOut: 5 });
  });

  it('recordUsage of a watch run counts watchLlmRuns, not turns', async () => {
    const db = makeDb();
    const repo = new AgentRepository(db as any);
    await repo.recordUsage({ day: '2026-12-01', source: 'platform', tokensIn: 10, tokensOut: 5, kind: 'watch' });
    const arg = (db.agentUsage.upsert.mock.calls[0] as any[])[0];
    expect(arg.update).toEqual({ watchLlmRuns: { increment: 1 }, tokensIn: { increment: 10 }, tokensOut: { increment: 5 } });
    expect(arg.create).toMatchObject({ source: 'platform', turns: 0, watchLlmRuns: 1, tokensIn: 10, tokensOut: 5 });
  });

  it('recordUsage of a memory pass counts memoryRuns, and memoryRunsOn sums them', async () => {
    const db = makeDb();
    const repo = new AgentRepository(db as any);
    await repo.recordUsage({ day: '2026-12-01', source: 'tenant', tokensIn: 4, tokensOut: 2, kind: 'memory' });
    const arg = (db.agentUsage.upsert.mock.calls[0] as any[])[0];
    expect(arg.update).toEqual({ memoryRuns: { increment: 1 }, tokensIn: { increment: 4 }, tokensOut: { increment: 2 } });
    expect(arg.create).toMatchObject({ turns: 0, watchLlmRuns: 0, memoryRuns: 1 });
    db.agentUsage.aggregate.mockResolvedValueOnce({ _sum: { memoryRuns: 7 } } as any);
    expect(await repo.memoryRunsOn('2026-12-01')).toBe(7);
    expect((db.agentUsage.aggregate.mock.calls[0] as any[])[0]).toEqual({ where: { day: new Date('2026-12-01T00:00:00.000Z') }, _sum: { memoryRuns: true } });
  });

  it('quietConversations returns recent quiet conversations with new messages since their pass, with their typed messages', async () => {
    const db = makeDb();
    const t = (h: number) => new Date(Date.UTC(2026, 11, 3, h));
    db.agentConversation.findMany = vi.fn(async () => [
      { id: 'new', userId: 'u1', origin: 'chat', memoryPassAt: null, updatedAt: t(8) },
      { id: 'passed', userId: 'u1', origin: 'chat', memoryPassAt: t(9), updatedAt: t(8) },
      { id: 'again', userId: 'u2', origin: 'alert', memoryPassAt: t(5), updatedAt: t(7) },
    ]) as any;
    (db as any).agentMessage.findMany = vi.fn(async () => [
      { id: 'm1', conversationId: 'new', role: 'user', content: 'USD', trace: null, tokensIn: 0, tokensOut: 0, createdAt: t(8) },
    ]);
    const repo = new AgentRepository(db as any);
    const quiet = await repo.quietConversations({ before: t(10), since: t(0), limit: 5 });
    expect(quiet.map((c) => c.id)).toEqual(['new', 'again']);
    expect(quiet[0]).toMatchObject({ userId: 'u1', origin: 'chat', memoryPassAt: null, updatedAt: t(8), messages: [{ role: 'user', content: 'USD' }] });
    expect(quiet[1]!.messages).toEqual([]);
    expect((db.agentConversation.findMany as any).mock.calls[0][0].where).toEqual({ updatedAt: { lt: t(10), gte: t(0) } });
    expect((db as any).agentMessage.findMany.mock.calls[0][0].where).toEqual({ conversationId: { in: ['new', 'again'] }, role: 'user' });
  });

  it('markMemoryPass keeps the conversation in its place in the list', async () => {
    const db = makeDb();
    const repo = new AgentRepository(db as any);
    const kept = new Date('2026-12-03T08:00:00Z');
    await repo.markMemoryPass('c1', new Date('2026-12-03T10:00:00Z'), kept);
    expect((db.agentConversation.update.mock.calls[0] as any[])[0]).toEqual({
      where: { id: 'c1' },
      data: { memoryPassAt: new Date('2026-12-03T10:00:00Z'), updatedAt: kept },
    });
  });

  it('platformTokensOn sums platform tokens of one day', async () => {
    const db = makeDb();
    db.agentUsage.aggregate.mockResolvedValueOnce({ _sum: { tokensIn: 30, tokensOut: 12 } } as any);
    const repo = new AgentRepository(db as any);
    expect(await repo.platformTokensOn('2026-12-01')).toBe(42);
    expect((db.agentUsage.aggregate.mock.calls[0] as any[])[0].where).toEqual({
      day: new Date('2026-12-01T00:00:00.000Z'),
      source: 'platform',
    });
    expect(await repo.platformTokensOn('2026-12-02')).toBe(0);
  });

  it('usageSummary sums the range and defaults to zero', async () => {
    const db = makeDb();
    const repo = new AgentRepository(db as any);
    expect(await repo.usageSummary({ from: '2026-12-01', to: '2026-12-31' })).toEqual({ turns: 0, tokensIn: 0, tokensOut: 0 });
    expect((db.agentUsage.aggregate.mock.calls[0] as any[])[0].where.day).toEqual({
      gte: new Date('2026-12-01T00:00:00.000Z'),
      lte: new Date('2026-12-31T00:00:00.000Z'),
    });
  });

  it('title is cut to 80 characters', async () => {
    const db = makeDb();
    const repo = new AgentRepository(db as any);
    await repo.createConversation({ userId: 'u1', title: 'x'.repeat(200), context: null });
    const data = (db.agentConversation.create.mock.calls[0] as any[])[0].data;
    expect(data.title).toHaveLength(80);
  });

  describe('actions', () => {
    const before = new Date('2026-12-02T11:00:00Z');
    const after = new Date('2026-12-02T13:00:00Z');

    it('createAction stores a pending row and returns an ISO expiresAt', async () => {
      const store = makeActionStore();
      const repo = new AgentRepository(makeDb({ agentAction: store }) as any);
      const view = await repo.createAction({
        conversationId: 'c1', userId: 'u1', tool: 't', title: 'T', args: { a: 1 }, preview: null, destructive: true,
        expiresAt: new Date('2026-12-02T12:00:00Z'),
      });
      expect(view).toMatchObject({ status: 'pending', destructive: true, expiresAt: '2026-12-02T12:00:00.000Z', error: null });
    });

    it('recordAppliedAction stores a running auto-applied row that cannot be claimed', async () => {
      const store = makeActionStore();
      const repo = new AgentRepository(makeDb({ agentAction: store }) as any);
      const view = await repo.recordAppliedAction({
        conversationId: 'c1', userId: 'u1', tool: 'pause_watch', title: 'Pause watch', args: { id: 'w1', paused: true },
        preview: { changes: [{ field: 'State', before: 'ok', after: 'paused' }] }, destructive: false, now: before,
      });
      expect(store.rows[0]).toMatchObject({ status: 'running', autoApplied: true, decidedAt: before, expiresAt: before });
      expect(view).toMatchObject({ id: 'a1', status: 'running', autoApplied: true, tool: 'pause_watch' });
      expect(await repo.claimAction('u1', view.id, before)).toBe(false);
    });

    it('action views carry autoApplied only when set', async () => {
      const repo = new AgentRepository(makeDb({ agentAction: makeActionStore([action(), action({ id: 'a2', status: 'done', autoApplied: true })]) }) as any);
      const views = await repo.listActions('c1', before);
      expect(views[0]).not.toHaveProperty('autoApplied');
      expect(views[1]).toMatchObject({ id: 'a2', autoApplied: true });
    });

    it('marks an auto-applied action whose result was filed as a suggestion', async () => {
      const repo = new AgentRepository(makeDb({ agentAction: makeActionStore([action({ status: 'done', autoApplied: true, result: { status: 'suggested', note: 'n' } })]) }) as any);
      expect((await repo.listActions('c1', before))[0]).toMatchObject({ autoApplied: true, suggested: true });
    });

    it('claimAction succeeds once then fails', async () => {
      const repo = new AgentRepository(makeDb({ agentAction: makeActionStore([action()]) }) as any);
      expect(await repo.claimAction('u1', 'a1', before)).toBe(true);
      expect(await repo.claimAction('u1', 'a1', before)).toBe(false);
    });

    it('claimAction fails on an expired action', async () => {
      const repo = new AgentRepository(makeDb({ agentAction: makeActionStore([action()]) }) as any);
      expect(await repo.claimAction('u1', 'a1', after)).toBe(false);
    });

    it('claimAction fails for another user', async () => {
      const repo = new AgentRepository(makeDb({ agentAction: makeActionStore([action()]) }) as any);
      expect(await repo.claimAction('u2', 'a1', before)).toBe(false);
    });

    it('getAction reports past-expiry pending as expired and persists it', async () => {
      const store = makeActionStore([action()]);
      const repo = new AgentRepository(makeDb({ agentAction: store }) as any);
      const got = await repo.getAction('u1', 'a1', after);
      expect(got?.status).toBe('expired');
      expect(got?.conversationId).toBe('c1');
      expect(store.rows[0].status).toBe('expired');
      expect((await repo.getAction('u1', 'a1', before))?.status).toBe('expired');
    });

    it('getAction reports a running action claimed over 5 minutes ago as failed and persists it', async () => {
      const store = makeActionStore([action({ status: 'running', decidedAt: new Date('2026-12-02T10:54:00Z') })]);
      const repo = new AgentRepository(makeDb({ agentAction: store }) as any);
      const got = await repo.getAction('u1', 'a1', before);
      expect(got).toMatchObject({ status: 'failed', error: 'Outcome unknown. Check the result before trying again.' });
      expect(store.rows[0]).toMatchObject({ status: 'failed', error: 'Outcome unknown. Check the result before trying again.' });
    });

    it('getAction keeps a recently claimed action running', async () => {
      const repo = new AgentRepository(makeDb({ agentAction: makeActionStore([action({ status: 'running', decidedAt: new Date('2026-12-02T10:58:00Z') })]) }) as any);
      expect((await repo.getAction('u1', 'a1', before))?.status).toBe('running');
    });

    it('claimAction records the claim time', async () => {
      const store = makeActionStore([action()]);
      const repo = new AgentRepository(makeDb({ agentAction: store }) as any);
      await repo.claimAction('u1', 'a1', before);
      expect(store.rows[0].decidedAt).toEqual(before);
    });

    it('listActions reports a stale running action as failed', async () => {
      const repo = new AgentRepository(makeDb({ agentAction: makeActionStore([action({ status: 'running', decidedAt: new Date('2026-12-02T10:54:00Z') })]) }) as any);
      expect((await repo.listActions('c1', before))[0]).toMatchObject({ status: 'failed', error: 'Outcome unknown. Check the result before trying again.' });
    });

    it('getAction keeps a live pending action pending', async () => {
      const repo = new AgentRepository(makeDb({ agentAction: makeActionStore([action()]) }) as any);
      expect((await repo.getAction('u1', 'a1', before))?.status).toBe('pending');
    });

    it('getAction returns null for another user', async () => {
      const repo = new AgentRepository(makeDb({ agentAction: makeActionStore([action()]) }) as any);
      expect(await repo.getAction('u2', 'a1', before)).toBeNull();
    });

    it('supersedePending cancels only pending rows of that conversation', async () => {
      const store = makeActionStore([
        action({ id: 'p1' }),
        action({ id: 'd1', status: 'done' }),
        action({ id: 'o1', conversationId: 'c2' }),
      ]);
      const repo = new AgentRepository(makeDb({ agentAction: store }) as any);
      expect(await repo.supersedePending('c1')).toBe(1);
      const by = (id: string) => store.rows.find((r) => r.id === id);
      expect(by('p1')).toMatchObject({ status: 'cancelled', error: 'superseded' });
      expect(by('d1').status).toBe('done');
      expect(by('o1').status).toBe('pending');
    });

    it('cancelAction cancels pending and refuses done', async () => {
      const store = makeActionStore([action({ id: 'p1' }), action({ id: 'd1', status: 'done' })]);
      const repo = new AgentRepository(makeDb({ agentAction: store }) as any);
      expect(await repo.cancelAction('u1', 'p1')).toBe(true);
      expect(await repo.cancelAction('u1', 'd1')).toBe(false);
    });

    it('finishAction records outcome and decidedAt', async () => {
      const store = makeActionStore([action({ status: 'running' })]);
      const repo = new AgentRepository(makeDb({ agentAction: store }) as any);
      await repo.finishAction('a1', { status: 'done', result: { ok: 1 } });
      expect(store.rows[0]).toMatchObject({ status: 'done', result: { ok: 1 } });
      expect(store.rows[0].decidedAt).toBeInstanceOf(Date);
    });

    it('listActions returns views for the conversation', async () => {
      const repo = new AgentRepository(makeDb({ agentAction: makeActionStore([action(), action({ id: 'x', conversationId: 'c2' })]) }) as any);
      expect((await repo.listActions('c1')).map((a) => a.id)).toEqual(['a1']);
    });

    it('listActions reports a past-expiry pending action as expired', async () => {
      const repo = new AgentRepository(makeDb({ agentAction: makeActionStore([action(), action({ id: 'a2', status: 'done' })]) }) as any);
      const later = new Date('2026-12-02T12:00:01Z');
      expect((await repo.listActions('c1', later)).map((a) => [a.id, a.status])).toEqual([['a1', 'expired'], ['a2', 'done']]);
      expect((await repo.listActions('c1', new Date('2026-12-02T11:00:00Z')))[0].status).toBe('pending');
    });
  });
});
