import { defineRoute } from '@/lib/api/define-route';
import { makeAuthoring } from '@/composition/make-authoring';
import { authoringDepsFromLocals } from '@/composition/authoring-runtime';

export const GET = defineRoute('GET /api/page/domains', { feature: 'PAGES' }, async ({ locals }) => {
  const domains = await makeAuthoring(authoringDepsFromLocals(locals)).pageDashboard.listDomains();
  return domains.map((d) => ({ id: d.id, host: d.host, isPrimary: d.isPrimary, pageCount: d.pageCount }));
});
