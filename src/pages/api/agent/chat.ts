import type { APIRoute } from 'astro';
import { handleChat } from '@/lib/agent/chat';
import { agentDeps } from '@/lib/agent/deps';
import { featureDenial } from '@/lib/api/feature-denial';
import { getPrincipal } from '@/modules/identity/published/principal';

export const POST: APIRoute = async ({ request, locals }) => {
  const denied = featureDenial('AGENT');
  if (denied) return denied;
  return handleChat({ request, locals, principal: getPrincipal()!, deps: agentDeps() });
};
