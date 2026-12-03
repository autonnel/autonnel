import type { APIRoute } from 'astro';
import { handleDeleteGoal } from '@/lib/agent/goals/api';
import { makeGoalRepository } from '@/lib/agent/goals/repository';
import { featureDenial } from '@/lib/api/feature-denial';
import { getPrincipal } from '@/modules/identity/published/principal';

export const DELETE: APIRoute = async ({ params, request }) => {
  const denied = featureDenial('AGENT_WATCHES');
  if (denied) return denied;
  return handleDeleteGoal({ id: params.id ?? '', request, principal: getPrincipal()! }, { goals: makeGoalRepository() });
};
