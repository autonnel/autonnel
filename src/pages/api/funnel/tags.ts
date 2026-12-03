import { defineRoute } from '@/lib/api/define-route';
import { makeFunnelDashboard } from '@/composition/make-funnel-dashboard';
import { countTags } from '@/lib/funnels/tags';

export { countTags };

export const GET = defineRoute('GET /api/funnel/tags', { feature: 'FUNNELS' }, async () => {
  const { funnels } = makeFunnelDashboard();
  return { tags: countTags(await funnels.list()) };
});
