import { getCache } from '@/lib/adapters/cache';
import { getAgentAccess } from '@/lib/agent-access/config';
import { getSiteTimezone } from '@/lib/config/keys';
import { resolveVisibleFunnels } from '@/lib/policy/visible-funnels';
import type { ActionDeps } from './actions';
import { checkTokenBudget } from './budget';
import { runAgentLoop } from './loop';
import { resolveAgentModel } from './model';
import { makeAgentRepository } from './repository';
import { loadAgentMemory } from './memory/context';
import { captureRequestScope } from './scope';
import { knownAgentToolNames } from './tool-names';
import { buildAgentTools } from './tools';

export function agentDeps(): ActionDeps {
  return {
    repository: makeAgentRepository,
    cache: getCache(),
    resolveModel: resolveAgentModel,
    runLoop: runAgentLoop,
    buildTools: buildAgentTools,
    visibleFunnels: (userId) => resolveVisibleFunnels({ id: userId }),
    siteTimezone: getSiteTimezone,
    operatorInstructions: async () => (await getAgentAccess(knownAgentToolNames())).instructions,
    memory: loadAgentMemory,
    captureScope: captureRequestScope,
    now: () => new Date(),
    tokenBudget: (input) => checkTokenBudget({ ...input, usedPlatformTokens: () => makeAgentRepository().platformTokensOn(input.day) }),
  };
}
