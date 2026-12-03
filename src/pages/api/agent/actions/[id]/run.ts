import type { APIRoute } from 'astro';
import { handleRunAction } from '@/lib/agent/actions';
import { agentDeps } from '@/lib/agent/deps';
import { featureDenial } from '@/lib/api/feature-denial';
import { getPrincipal } from '@/modules/identity/published/principal';

export const POST: APIRoute = async ({ params, request, locals }) => {
  const denied = featureDenial('AGENT');
  if (denied) return denied;
  return handleRunAction({ id: params.id, request, locals, principal: getPrincipal()!, deps: agentDeps() });
};
