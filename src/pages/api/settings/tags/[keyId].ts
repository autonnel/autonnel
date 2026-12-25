import { z } from 'zod';
import { makeTags } from '@/composition/make-tags';
import { ApiError, defineRoute } from '@/lib/api/define-route';
import { tagErrors, tagTypesSchema } from '@/lib/tags/route';

const patchSchema = (types: ReturnType<typeof tagTypesSchema>) => z.object({
  name: z.string().optional(),
  multi: z.boolean().optional(),
  restricted: z.boolean().optional(),
  requiredOn: types.optional(),
  appliesTo: types.optional(),
});

export const PUT = defineRoute('PUT /api/settings/tags/:keyId', { feature: 'SETTINGS_TAGS' }, async ({ params, input }) => {
  const tags = makeTags();
  const parsed = patchSchema(tagTypesSchema(tags.types())).safeParse(input);
  if (!parsed.success) throw new ApiError(400, 'Invalid tag key');
  return tagErrors(() => tags.updateKey(params.keyId!, parsed.data));
});

export const DELETE = defineRoute('DELETE /api/settings/tags/:keyId', { feature: 'SETTINGS_TAGS' }, async ({ params }) => {
  await tagErrors(() => makeTags().deleteKey(params.keyId!));
  return { ok: true as const };
});
