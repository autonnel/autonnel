import { z } from 'zod';
import { makeTags } from '@/composition/make-tags';
import { ApiError, defineRoute } from '@/lib/api/define-route';
import { tagErrors, tagTypesSchema } from '@/lib/tags/route';

const keySchema = (types: ReturnType<typeof tagTypesSchema>) => z.object({
  name: z.string(),
  multi: z.boolean().default(false),
  restricted: z.boolean().default(false),
  requiredOn: types.default([]),
  appliesTo: types,
});
const orderSchema = z.object({ order: z.array(z.string()).min(1) });

export const GET = defineRoute('GET /api/settings/tags', { feature: 'SETTINGS_TAGS' }, async () => {
  const tags = makeTags();
  return { keys: await tags.overview(), types: tags.types() };
});

export const POST = defineRoute('POST /api/settings/tags', { feature: 'SETTINGS_TAGS' }, async ({ input }) => {
  const tags = makeTags();
  const parsed = keySchema(tagTypesSchema(tags.types())).safeParse(input);
  if (!parsed.success) throw new ApiError(400, 'Invalid tag key');
  return tagErrors(() => tags.createKey(parsed.data));
});

export const PUT = defineRoute('PUT /api/settings/tags', { feature: 'SETTINGS_TAGS' }, async ({ input }) => {
  const parsed = orderSchema.safeParse(input);
  if (!parsed.success) throw new ApiError(400, 'order must list tag key ids');
  await tagErrors(() => makeTags().reorderKeys(parsed.data.order));
  return { ok: true as const };
});
