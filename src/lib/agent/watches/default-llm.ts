import { getSiteTimezone } from '@/lib/config/keys';
import { checkTokenBudget } from '../budget';
import { dayInTimezone } from '../day';
import { runAgentLoop } from '../loop';
import { resolveAgentModel } from '../model';
import { makeAgentRepository } from '../repository';
import { makeWatchLlm, type WatchLlm } from './llm-judge';

export const siteDay = async (): Promise<string> => dayInTimezone(new Date(), await getSiteTimezone());

// Shared by scheduled runs and chat drafts, so both record usage and respect the daily allowance.
export function defaultWatchLlm(): WatchLlm {
  return makeWatchLlm({
    resolveModel: resolveAgentModel,
    budget: (input) => checkTokenBudget({ ...input, usedPlatformTokens: () => makeAgentRepository().platformTokensOn(input.day) }),
    recordUsage: (input) => makeAgentRepository().recordUsage(input),
    siteDay,
    runLoop: runAgentLoop,
  });
}
