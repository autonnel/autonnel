import { defineRoute, ApiError } from '@/lib/api/define-route';
import { makeAuthoring } from '@/composition/make-authoring';
import { authoringDepsFromLocals } from '@/composition/authoring-runtime';
import { toPageTemplateDto } from '@/composition/page-template-dto';
import { getPrincipal } from '@/modules/identity/application/principal-resolution';
import { PageDashboardError } from '@/modules/authoring/application/page-dashboard-service';

export const POST = defineRoute(
  'POST /api/page/:pageId/save-as-template',
  { feature: 'PAGES', status: 201 },
  async ({ input, params, locals }) => {
    const principal = getPrincipal();
    const createdById = principal?.userId ?? null;
    try {
      const saved = await makeAuthoring(authoringDepsFromLocals(locals)).pageTemplates.saveFromPage(
        params.pageId!,
        input?.name,
        createdById,
      );
      return toPageTemplateDto(saved);
    } catch (err) {
      if (err instanceof PageDashboardError) throw new ApiError(err.status, err.message);
      throw err;
    }
  },
);
