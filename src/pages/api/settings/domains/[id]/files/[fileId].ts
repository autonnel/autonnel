import { defineRoute } from '@/lib/api/define-route';
import { makeSiteConfig } from '@/composition/make-site-config';
import { requireDomain } from '@/lib/api/domain-scripts';
import { asApiErrors, readFileWrite, toFileDto } from '@/lib/api/domain-files';

export const PUT = defineRoute('PUT /api/settings/domains/:id/files/:fileId', { feature: 'SETTINGS_DOMAINS' }, async ({ input, params, request }) => {
  const domainId = await requireDomain(params.id);
  const write = await readFileWrite(request, input as Record<string, unknown> | null);
  return toFileDto(await asApiErrors(() => makeSiteConfig().files.update(domainId, String(params.fileId), write)));
});

export const DELETE = defineRoute('DELETE /api/settings/domains/:id/files/:fileId', { feature: 'SETTINGS_DOMAINS' }, async ({ params }) => {
  const domainId = await requireDomain(params.id);
  await asApiErrors(() => makeSiteConfig().files.remove(domainId, String(params.fileId)));
  return { success: true as const };
});
