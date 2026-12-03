import { defineRoute, ApiError } from '@/lib/api/define-route';
import { makeAuthoring } from '@/composition/make-authoring';
import { authoringDepsFromLocals } from '@/composition/authoring-runtime';
import { PageDashboardError } from '@/modules/authoring/application/page-dashboard-service';
import { requireFeature } from '@/modules/identity/application/principal-resolution';
import { toFeatureKey } from '@/modules/identity/domain/feature-key';

export const DELETE = defineRoute(
  'DELETE /api/page-templates/:templateId',
  { feature: 'PAGES_DELETE' },
  async ({ params, locals }) => {
    requireFeature(toFeatureKey('PAGES'));
    try {
      await makeAuthoring(authoringDepsFromLocals(locals)).pageTemplates.delete(params.templateId!);
      return { success: true } as const;
    } catch (err) {
      if (err instanceof PageDashboardError) throw new ApiError(err.status, err.message);
      throw err;
    }
  },
);
