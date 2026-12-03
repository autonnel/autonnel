import type { APIRoute } from 'astro';
import { handleListWatches } from '@/lib/agent/watches/api';
import { featureDenial } from '@/lib/api/feature-denial';
import { makeWatchesApiDeps } from '@/composition/watches-api-deps';
import { getPrincipal } from '@/modules/identity/published/principal';

export const GET: APIRoute = async () => {
  const denied = featureDenial('AGENT_WATCHES');
  if (denied) return denied;
  return handleListWatches(makeWatchesApiDeps(), getPrincipal() ?? undefined);
};
