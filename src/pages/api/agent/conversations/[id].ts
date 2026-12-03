import type { APIRoute } from 'astro';
import { handleDeleteConversation, handleGetConversation } from '@/lib/agent/chat';
import { makeAgentRepository } from '@/lib/agent/repository';
import { featureDenial } from '@/lib/api/feature-denial';
import { getPrincipal } from '@/modules/identity/published/principal';

export const GET: APIRoute = async ({ params }) => {
  const denied = featureDenial('AGENT');
  if (denied) return denied;
  return handleGetConversation({ userId: getPrincipal()!.userId, id: params.id, repository: makeAgentRepository() });
};

export const DELETE: APIRoute = async ({ params }) => {
  const denied = featureDenial('AGENT');
  if (denied) return denied;
  return handleDeleteConversation({ userId: getPrincipal()!.userId, id: params.id, repository: makeAgentRepository() });
};
