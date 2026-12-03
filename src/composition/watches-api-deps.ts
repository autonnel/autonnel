import { makeGoalRepository } from '@/lib/agent/goals/repository';
import type { WatchesApiDeps } from '@/lib/agent/watches/api';
import { makeWatchKeyRepository } from '@/lib/agent/watches/keys';
import { makeWatchRepository } from '@/lib/agent/watches/repository';
import { makeAuditEventSource } from '@/lib/audit/repository';
import { getNotificationsRoutes } from '@/lib/config/keys';
import { getBasePrisma } from '@/lib/db';
import { resolveVisibleFunnels } from '@/lib/policy/visible-funnels';
import { getCurrentTenantId } from '@/lib/tenant/context';

export function makeWatchesApiDeps(): WatchesApiDeps {
  return {
    repository: makeWatchRepository(),
    users: async (ids) =>
      ids.length === 0 ? [] : getBasePrisma().user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true } }),
    pairingNames: async () => new Map(((await getNotificationsRoutes()) ?? []).map((p) => [p.id, p.name])),
    now: () => new Date(),
    visibleFunnels: (id) => resolveVisibleFunnels({ id }),
    latestAuditSeq: () => makeAuditEventSource().latestSeq(getCurrentTenantId()),
    alertingKeys: (ids) => makeWatchKeyRepository().alertingCounts(ids),
    goals: () => makeGoalRepository().list(),
  };
}
