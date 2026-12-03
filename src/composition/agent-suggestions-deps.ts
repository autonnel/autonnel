import { makeGoalRepository } from '@/lib/agent/goals/repository';
import { SuggestionRepository, type Viewer, type ViewerDeps } from '@/lib/agent/goals/suggestions';
import { makeWatchRepository } from '@/lib/agent/watches/repository';
import { resolveVisibleFunnels } from '@/lib/policy/visible-funnels';
import { getCurrentTenantId } from '@/lib/tenant/context';
import { getPrincipal } from '@/modules/identity/published/principal';
import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';

export async function currentViewer(): Promise<Viewer> {
  const userId = getPrincipal()!.userId;
  return { userId, visible: await resolveVisibleFunnels({ id: userId }) };
}

export function makeSuggestionViewerDeps(): ViewerDeps {
  const db = getTenantPrisma();
  return {
    store: new SuggestionRepository(db, getCurrentTenantId()),
    funnels: () => db.funnel.findMany({ select: { id: true, steps: true } }),
    pageNames: async (ids) => {
      const rows = (await db.page.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })) as Array<{ id: string; name: string }>;
      return new Map(rows.map((r) => [r.id, r.name]));
    },
    goals: (ownerId) => makeGoalRepository().list({ ownerId, status: 'active' }),
    goalWatches: async (goalIds) => (await makeWatchRepository().list()).filter((w) => w.goalId !== null && goalIds.includes(w.goalId)),
  };
}
