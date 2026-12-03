import { defineRoute, ApiError } from '@/lib/api/define-route';
import { requireFeature } from '@/modules/identity/application/principal-resolution';
import { toFeatureKey } from '@/modules/identity/domain/feature-key';
import { AgentAccessValidationError } from '@/lib/agent-access/config';
import { loadAgentAccessWire, saveAgentAccess } from '@/composition/agent-access-settings';

// Tenant-wide: plain API_KEYS only manages the caller's own keys, so editing what every key's
// agent reads also needs SETTINGS_USERS.
const requireManager = () => requireFeature(toFeatureKey('SETTINGS_USERS'));

export const GET = defineRoute('GET /api/settings/agent-access', { feature: 'API_KEYS' }, async () => {
  requireManager();
  return loadAgentAccessWire();
});

export const PUT = defineRoute('PUT /api/settings/agent-access', { feature: 'API_KEYS' }, async ({ input }) => {
  requireManager();
  try {
    return await saveAgentAccess(input);
  } catch (err) {
    if (err instanceof AgentAccessValidationError) throw new ApiError(400, err.message);
    throw err;
  }
});
