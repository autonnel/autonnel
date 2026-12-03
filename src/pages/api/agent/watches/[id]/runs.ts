import type { APIRoute } from 'astro';
import { handleListWatchRuns } from '@/lib/agent/watches/api';
import { featureDenial } from '@/lib/api/feature-denial';
import { makeWatchesApiDeps } from '@/composition/watches-api-deps';
import { getPrincipal } from '@/modules/identity/published/principal';

export const GET: APIRoute = async ({ params, url }) => {
  const denied = featureDenial('AGENT_WATCHES');
  if (denied) return denied;
  return handleListWatchRuns({ id: params.id ?? '', limit: url.searchParams.get('limit'), principal: getPrincipal()! }, makeWatchesApiDeps());
};
