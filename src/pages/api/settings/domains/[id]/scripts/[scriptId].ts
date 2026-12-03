import { defineRoute, ApiError } from '@/lib/api/define-route';
import { makeSiteConfig } from '@/composition/make-site-config';
import { ScriptNotFoundError } from '@/modules/site-config/application/manage-scripts.service';
import { toScriptDto, requireDomain } from '@/lib/api/domain-scripts';

export const PUT = defineRoute('PUT /api/settings/domains/:id/scripts/:scriptId', { feature: 'SETTINGS_DOMAINS' }, async ({ input, params }) => {
  const domainId = await requireDomain(params.id);
  try {
    return toScriptDto(await makeSiteConfig().scripts.update(domainId, params.scriptId ?? '', {
      name: input?.name,
      content: input?.content,
      position: input?.position,
      enabled: input?.enabled,
      order: input?.order,
    }));
  } catch (err) {
    if (err instanceof ScriptNotFoundError) throw new ApiError(404, 'Script not found');
    throw new ApiError(400, (err as Error).message);
  }
});

export const DELETE = defineRoute('DELETE /api/settings/domains/:id/scripts/:scriptId', { feature: 'SETTINGS_DOMAINS' }, async ({ params }) => {
  const domainId = await requireDomain(params.id);
  try {
    await makeSiteConfig().scripts.remove(domainId, params.scriptId ?? '');
  } catch (err) {
    if (err instanceof ScriptNotFoundError) throw new ApiError(404, 'Script not found');
    throw err;
  }
  return { success: true } as const;
});
