import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import type { VisibleFunnels } from '@/lib/plugins/types';
import { toFeatureKey } from '@/modules/shared-kernel/feature-key';
import type { Principal } from '@/modules/shared-kernel/principal';
import { makeGoalRepository } from '../goals/repository';
import { canReadWatchData, mayReadGoalNote } from '../watches/access';
import { makeWatchRepository } from '../watches/repository';
import type { NoteViewer } from './notes';

const AGENT_WATCHES = toFeatureKey('AGENT_WATCHES');

export function makeNoteViewer(principal: Principal, visible: VisibleFunnels): NoteViewer {
  const db = getTenantPrisma() as any;
  const cache = new Map<string, Promise<unknown>>();
  const once = <T>(key: string, load: () => Promise<T>): Promise<T> => {
    if (!cache.has(key)) cache.set(key, load());
    return cache.get(key) as Promise<T>;
  };
  return {
    principal,
    visible,
    canSeeGoal: (id) =>
      once(`goal:${id}`, async () => {
        const goal = await makeGoalRepository().get(id);
        if (!goal) return null;
        if (goal.ownerId === principal.userId) return true;
        if (!principal.permissions.has(AGENT_WATCHES)) return false;
        return mayReadGoalNote(goal, await makeWatchRepository().list({ goalId: id }), principal, visible);
      }),
    canSeeWatch: (id) =>
      once(`watch:${id}`, async () => {
        const watch = await makeWatchRepository().get(id);
        if (!watch) return null;
        if (watch.ownerId === principal.userId) return true;
        return principal.permissions.has(AGENT_WATCHES) && canReadWatchData(watch.spec, principal, visible);
      }),
    pageFunnelIds: (id) =>
      once(`page:${id}`, async () => {
        const page = await db.page.findFirst({ where: { id }, select: { id: true } });
        if (!page) return null;
        const funnels = await db.funnel.findMany({ where: { steps: { array_contains: [{ pageId: id }] } }, select: { id: true } });
        return funnels.map((f: { id: string }) => f.id);
      }),
    ownsTask: (scope) =>
      once(`owner:${scope.type}:${scope.id}`, async () => {
        const task = scope.type === 'goal' ? await makeGoalRepository().get(scope.id) : await makeWatchRepository().get(scope.id);
        return task?.ownerId === principal.userId;
      }),
    funnelExists: (id) => once(`funnel:${id}`, async () => !!(await db.funnel.findFirst({ where: { id }, select: { id: true } }))),
  };
}
