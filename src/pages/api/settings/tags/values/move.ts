import { z } from 'zod';
import { makeTags } from '@/composition/make-tags';
import { ApiError, defineRoute } from '@/lib/api/define-route';
import { tagErrors } from '@/lib/tags/route';

const schema = z.object({ valueIds: z.array(z.string()).min(1), toKeyId: z.string().min(1) });

export const POST = defineRoute('POST /api/settings/tags/values/move', { feature: 'SETTINGS_TAGS' }, async ({ input }) => {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new ApiError(400, 'valueIds and toKeyId are required');
  return tagErrors(() => makeTags().moveValues(parsed.data.valueIds, parsed.data.toKeyId));
});
