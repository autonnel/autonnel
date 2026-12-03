import type { APIRoute } from 'astro';
import { handleDeleteWatch, handlePatchWatch } from '@/lib/agent/watches/api';
import { featureDenial } from '@/lib/api/feature-denial';
import { makeWatchesApiDeps } from '@/composition/watches-api-deps';
import { getPrincipal } from '@/modules/identity/published/principal';

export const PATCH: APIRoute = async ({ params, request }) => {
  const denied = featureDenial('AGENT_WATCHES');
  if (denied) return denied;
  const body = await request.json().catch(() => null);
  return handlePatchWatch({ id: params.id ?? '', body, userId: getPrincipal()!.userId }, makeWatchesApiDeps());
};

export const DELETE: APIRoute = async ({ params }) => {
  const denied = featureDenial('AGENT_WATCHES');
  if (denied) return denied;
  return handleDeleteWatch(params.id ?? '', makeWatchesApiDeps());
};
