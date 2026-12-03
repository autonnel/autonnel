import { requireFeature, getPrincipal, ForbiddenError } from '@/modules/identity/published/principal';

// 401 for no principal at all, 403 for a principal that lacks the feature -- matches
// withAuthAnyOf's split (src/lib/api-helpers.ts) used by the other ads endpoints.
export function forbiddenJson(status: 401 | 403): Response {
  const message = status === 401 ? 'Unauthorized' : 'Forbidden';
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

// Connecting an ad account is reachable from both Settings -> Ads and the Marketing page.
export function adsConnectForbidden(): Response | null {
  for (const key of ['SETTINGS_ADS', 'MARKETING']) {
    try {
      requireFeature(key);
      return null;
    } catch (err) {
      if (!(err instanceof ForbiddenError)) throw err;
    }
  }
  return forbiddenJson(getPrincipal() ? 403 : 401);
}
