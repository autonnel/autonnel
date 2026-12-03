import { requireFeature, getPrincipal, ForbiddenError } from '@/modules/identity/published/principal';

// For raw APIRoute handlers: a JSON 401/403 instead of letting ForbiddenError surface as a 500.
export function featureDenial(...features: string[]): Response | null {
  try {
    for (const f of features) requireFeature(f);
    return null;
  } catch (err) {
    if (!(err instanceof ForbiddenError)) throw err;
    const status = getPrincipal() ? 403 : 401;
    return new Response(JSON.stringify({ error: status === 401 ? 'Unauthorized' : 'Forbidden' }), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  }
}
