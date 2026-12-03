import type { APIRoute } from 'astro';
import { handleListConversations } from '@/lib/agent/chat';
import { makeAgentRepository } from '@/lib/agent/repository';
import { featureDenial } from '@/lib/api/feature-denial';
import { getPrincipal } from '@/modules/identity/published/principal';

export const GET: APIRoute = async () => {
  const denied = featureDenial('AGENT');
  if (denied) return denied;
  return handleListConversations({ userId: getPrincipal()!.userId, repository: makeAgentRepository() });
};
