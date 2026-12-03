import { defineRoute } from '@/lib/api/define-route';
import { makeAuthoring } from '@/composition/make-authoring';
import { authoringDepsFromLocals } from '@/composition/authoring-runtime';
import { mapDashboardError, readPageIds } from '@/lib/api/page-ids';

export const POST = defineRoute(
  'POST /api/page/domains/:domainId/detach',
  { feature: 'PAGES' },
  async ({ input, params, locals }) => {
    const pageIds = readPageIds(input);
    try {
      await makeAuthoring(authoringDepsFromLocals(locals)).pageDashboard.detachFromDomain(params.domainId!, pageIds);
      return { ok: true } as const;
    } catch (err) {
      return mapDashboardError(err);
    }
  },
);
