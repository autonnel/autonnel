import { makeTags } from '@/composition/make-tags';
import { ApiError, defineRoute } from '@/lib/api/define-route';
import { tagErrors } from '@/lib/tags/route';

export const POST = defineRoute('POST /api/settings/tags/:keyId/values', { feature: 'SETTINGS_TAGS' }, async ({ params, input }) => {
  const value = input?.value;
  if (typeof value !== 'string') throw new ApiError(400, 'value is required');
  return tagErrors(() => makeTags().addValue(params.keyId!, value));
});
