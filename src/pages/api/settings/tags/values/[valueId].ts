import { makeTags } from '@/composition/make-tags';
import { ApiError, defineRoute } from '@/lib/api/define-route';
import { tagErrors } from '@/lib/tags/route';

export const PUT = defineRoute('PUT /api/settings/tags/values/:valueId', { feature: 'SETTINGS_TAGS' }, async ({ params, input }) => {
  const value = input?.value;
  if (typeof value !== 'string') throw new ApiError(400, 'value is required');
  await tagErrors(() => makeTags().renameValue(params.valueId!, value));
  return { ok: true as const };
});

export const DELETE = defineRoute('DELETE /api/settings/tags/values/:valueId', { feature: 'SETTINGS_TAGS' }, async ({ params }) => {
  await tagErrors(() => makeTags().deleteValue(params.valueId!));
  return { ok: true as const };
});
