import { defineRoute } from '@/lib/api/define-route';
import { makeAuthoring } from '@/composition/make-authoring';
import { authoringDepsFromLocals } from '@/composition/authoring-runtime';
import { toPageTemplateDto } from '@/composition/page-template-dto';
import { getPrincipal } from '@/modules/identity/application/principal-resolution';
import { toFeatureKey } from '@/modules/identity/domain/feature-key';

export const GET = defineRoute('GET /api/page-templates', { feature: 'PAGES' }, async ({ locals }) => {
  const templates = await makeAuthoring(authoringDepsFromLocals(locals)).pageTemplates.list();
  return {
    templates: templates.map(toPageTemplateDto),
    canDelete: getPrincipal()?.permissions.has(toFeatureKey('PAGES_DELETE')) ?? false,
  };
});
