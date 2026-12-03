import { getPolicyHooks } from '@/lib/plugins/registry';
import type { VisibleFunnels } from '@/lib/plugins/types';
import { getCurrentTenantId } from '@/lib/tenant/context';
import { createLogger } from '@/lib/logger';

const log = createLogger('policy:visible-funnels');

export async function resolveVisibleFunnels(user: { id: string }): Promise<VisibleFunnels> {
  try {
    return await getPolicyHooks().visibleFunnels({ id: getCurrentTenantId() }, user);
  } catch (error) {
    log.error('visibleFunnels hook failed, denying all', { error, userId: user.id });
    return { all: false, funnelIds: [] };
  }
}
