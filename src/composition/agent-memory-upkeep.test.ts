import { describe, it, expect, vi, beforeEach } from 'vitest';
import { LlmNotConfiguredError } from '@/lib/llm/errors';

const h = vi.hoisted(() => ({ deps: [] as any[], model: null as null | { model: unknown; source: string }, budgetOk: true }));

vi.mock('@/lib/agent/memory/compact', async (orig) => ({
  ...(await orig<typeof import('@/lib/agent/memory/compact')>()),
  runMemoryCompaction: async (deps: unknown) => (h.deps.push(deps), { rewritten: 0, archived: 0, stale: 0, merged: 0, purged: 0 }),
}));
vi.mock('@/lib/agent/model', () => ({
  resolveAgentModel: async () => {
    if (!h.model) throw new LlmNotConfiguredError('none' as never);
    return h.model;
  },
}));
vi.mock('@/lib/agent/budget', () => ({ checkTokenBudget: async () => ({ ok: h.budgetOk }) }));
vi.mock('@/lib/agent/repository', () => ({ makeAgentRepository: () => ({ platformTokensOn: async () => 0, recordUsage: async () => {} }) }));
vi.mock('@/lib/adapters/cache', () => ({ getCache: () => ({ acquireLock: async () => true }) }));
vi.mock('@/lib/tenant/context', () => ({ getCurrentTenantId: () => 't1' }));
vi.mock('@/modules/platform/infra/prisma-tenant-extension', () => ({ getTenantPrisma: () => ({}) }));

import { compactMemoryOnce } from './agent-memory-upkeep';

beforeEach(() => {
  h.deps.length = 0;
  h.model = null;
  h.budgetOk = true;
});

describe('compactMemoryOnce', () => {
  it('still runs the note upkeep without a model, with the model steps off', async () => {
    expect(await compactMemoryOnce('2026-12-03', 12345)).toBe(true);
    expect(h.deps).toHaveLength(1);
    expect(h.deps[0]).toMatchObject({ rewrite: null, merge: null, deadline: 12345 });
  });

  it('still runs the note upkeep when the AI allowance is used up', async () => {
    h.model = { model: {}, source: 'platform' };
    h.budgetOk = false;
    await compactMemoryOnce('2026-12-03', 12345);
    expect(h.deps[0]).toMatchObject({ rewrite: null, merge: null });
  });

  it('passes the model steps and the deadline when a model is available', async () => {
    h.model = { model: {}, source: 'platform' };
    await compactMemoryOnce('2026-12-03', 999);
    expect(typeof h.deps[0].rewrite).toBe('function');
    expect(typeof h.deps[0].merge).toBe('function');
    expect(h.deps[0].deadline).toBe(999);
  });
});
