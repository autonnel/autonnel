import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_POLICY_HOOKS } from '@/lib/hooks/policy/defaults';

const agentBudget = vi.fn();

vi.mock('@/lib/plugins/registry', () => ({ getPolicyHooks: () => ({ agentBudget }) }));
vi.mock('@/lib/tenant/context', () => ({ getCurrentTenantId: () => 'tenant-1' }));

import { BUDGET_EXHAUSTED_CHAT, BUDGET_EXHAUSTED_RUN, checkTokenBudget, getAgentBudget } from './budget';

beforeEach(() => {
  agentBudget.mockReset().mockResolvedValue({});
});

describe('agentBudget hook default', () => {
  it('is an empty budget', async () => {
    expect(await DEFAULT_POLICY_HOOKS.agentBudget({ id: 't' })).toEqual({});
  });
});

describe('getAgentBudget', () => {
  it('defaults to unlimited tokens, 50 watches and 5 minutes', async () => {
    expect(await getAgentBudget()).toEqual({ dailyTokens: null, watchLimit: 50, minWatchIntervalMinutes: 5 });
    expect(agentBudget).toHaveBeenCalledWith({ id: 'tenant-1' });
  });

  it('uses the hook values', async () => {
    agentBudget.mockResolvedValue({ dailyTokens: 1000, watchLimit: 3, minWatchIntervalMinutes: 60 });
    expect(await getAgentBudget()).toEqual({ dailyTokens: 1000, watchLimit: 3, minWatchIntervalMinutes: 60 });
  });
});

describe('checkTokenBudget', () => {
  it('refuses a platform turn once the day is used up', async () => {
    agentBudget.mockResolvedValue({ dailyTokens: 1000 });
    const used = vi.fn(async () => 1000);
    expect(await checkTokenBudget({ source: 'platform', day: '2026-12-02', usedPlatformTokens: used })).toEqual({ ok: false });
    expect(used).toHaveBeenCalled();
  });

  it('allows a platform turn under the allowance', async () => {
    agentBudget.mockResolvedValue({ dailyTokens: 1000 });
    expect(await checkTokenBudget({ source: 'platform', day: '2026-12-02', usedPlatformTokens: async () => 999 })).toEqual({ ok: true });
  });

  it('ignores dailyTokens for tenant and default models', async () => {
    agentBudget.mockResolvedValue({ dailyTokens: 10 });
    const used = vi.fn(async () => 1_000_000);
    expect(await checkTokenBudget({ source: 'tenant', day: '2026-12-02', usedPlatformTokens: used })).toEqual({ ok: true });
    expect(await checkTokenBudget({ source: 'default', day: '2026-12-02', usedPlatformTokens: used })).toEqual({ ok: true });
    expect(used).not.toHaveBeenCalled();
  });

  it('allows platform turns without a token allowance', async () => {
    const used = vi.fn(async () => 1_000_000);
    expect(await checkTokenBudget({ source: 'platform', day: '2026-12-02', usedPlatformTokens: used })).toEqual({ ok: true });
    expect(used).not.toHaveBeenCalled();
  });

  it('exports the refusal messages', () => {
    expect(BUDGET_EXHAUSTED_CHAT).toBe("The assistant's daily allowance is used up. It resets tomorrow.");
    expect(BUDGET_EXHAUSTED_RUN).toBe('Daily AI allowance used up.');
  });
});
