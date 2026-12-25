import { makeTags } from '@/composition/make-tags';
import { ApiError, defineRoute } from '@/lib/api/define-route';
import { tagErrors } from '@/lib/tags/route';
import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';

export const PUT = defineRoute('PUT /api/marketing/:id/tags', { feature: 'MARKETING' }, async ({ params, input }) => {
  const attributes = input?.attributes;
  if (!attributes || typeof attributes !== 'object' || Array.isArray(attributes)) throw new ApiError(400, 'attributes is required');
  if ((await getTenantPrisma().adAccountConnection.count({ where: { id: params.id! } })) === 0) throw new ApiError(404, 'Ad account not found');
  return { attributes: await tagErrors(() => makeTags().set('ad_account', params.id!, attributes)) };
});
