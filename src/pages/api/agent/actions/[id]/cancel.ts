import type { APIRoute } from 'astro';
import { handleCancelAction } from '@/lib/agent/actions';
import { makeAgentRepository } from '@/lib/agent/repository';
import { featureDenial } from '@/lib/api/feature-denial';
import { getPrincipal } from '@/modules/identity/published/principal';

export const POST: APIRoute = async ({ params }) => {
  const denied = featureDenial('AGENT');
  if (denied) return denied;
  return handleCancelAction({ id: params.id, principal: getPrincipal()!, deps: { repository: makeAgentRepository, now: () => new Date() } });
};
