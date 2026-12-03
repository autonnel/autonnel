import type { AgentBudget } from '@/lib/plugins/types';
import { getPolicyHooks } from '@/lib/plugins/registry';
import { getCurrentTenantId } from '@/lib/tenant/context';
import type { AgentModelSource } from './model';

export const DEFAULT_WATCH_LIMIT = 50;
export const DEFAULT_MIN_WATCH_INTERVAL_MINUTES = 5;
export const BUDGET_EXHAUSTED_CHAT = "The assistant's daily allowance is used up. It resets tomorrow.";
export const BUDGET_EXHAUSTED_RUN = 'Daily AI allowance used up.';

export type EffectiveAgentBudget = Required<Pick<AgentBudget, 'watchLimit' | 'minWatchIntervalMinutes'>> & { dailyTokens: number | null };

export async function getAgentBudget(): Promise<EffectiveAgentBudget> {
  const budget = await getPolicyHooks().agentBudget({ id: getCurrentTenantId() });
  return {
    dailyTokens: budget.dailyTokens ?? null,
    watchLimit: budget.watchLimit ?? DEFAULT_WATCH_LIMIT,
    minWatchIntervalMinutes: budget.minWatchIntervalMinutes ?? DEFAULT_MIN_WATCH_INTERVAL_MINUTES,
  };
}

export async function checkTokenBudget(input: {
  source: AgentModelSource;
  day: string;
  usedPlatformTokens: () => Promise<number>;
}): Promise<{ ok: true } | { ok: false }> {
  if (input.source !== 'platform') return { ok: true };
  const { dailyTokens } = await getAgentBudget();
  if (dailyTokens === null) return { ok: true };
  return (await input.usedPlatformTokens()) < dailyTokens ? { ok: true } : { ok: false };
}
