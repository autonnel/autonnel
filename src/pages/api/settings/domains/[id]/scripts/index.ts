import { defineRoute, ApiError } from '@/lib/api/define-route';
import { makeSiteConfig } from '@/composition/make-site-config';
import { toScriptDto, requireDomain } from '@/lib/api/domain-scripts';

export const GET = defineRoute('GET /api/settings/domains/:id/scripts', { feature: 'SETTINGS_DOMAINS' }, async ({ params }) => {
  const domainId = await requireDomain(params.id);
  return (await makeSiteConfig().scripts.list(domainId)).map(toScriptDto);
});

export const POST = defineRoute('POST /api/settings/domains/:id/scripts', { feature: 'SETTINGS_DOMAINS', status: 201 }, async ({ input, params }) => {
  const domainId = await requireDomain(params.id);
  if (!input) throw new ApiError(400, 'Invalid request body');
  try {
    return toScriptDto(await makeSiteConfig().scripts.create(domainId, {
      name: String(input.name ?? ''),
      content: String(input.content ?? ''),
      position: String(input.position ?? ''),
      enabled: input.enabled,
      order: input.order,
    }));
  } catch (err) {
    throw new ApiError(400, (err as Error).message);
  }
});
