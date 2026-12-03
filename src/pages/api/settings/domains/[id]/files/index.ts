import { defineRoute, ApiError } from '@/lib/api/define-route';
import { makeSiteConfig } from '@/composition/make-site-config';
import { asApiErrors, readFileWrite, toFileDto } from '@/lib/api/domain-files';
import { MAX_BYTES_PER_DOMAIN, MAX_FILE_BYTES, MAX_FILES_PER_DOMAIN } from '@/modules/site-config/domain/domain-file';

async function requireDomainHost(id: string | undefined): Promise<{ id: string; host: string }> {
  const domain = (await makeSiteConfig().domains.list()).find((d) => d.id === id);
  if (!domain) throw new ApiError(404, 'Domain not found');
  return { id: domain.id, host: domain.host };
}

export const GET = defineRoute('GET /api/settings/domains/:id/files', { feature: 'SETTINGS_DOMAINS' }, async ({ params }) => {
  const domain = await requireDomainHost(params.id);
  const { files } = makeSiteConfig();
  const [list, usage] = await Promise.all([files.list(domain.id), files.usage(domain.id)]);
  return {
    files: list.map(toFileDto),
    usage,
    limits: { maxFileBytes: MAX_FILE_BYTES, maxFiles: MAX_FILES_PER_DOMAIN, maxBytes: MAX_BYTES_PER_DOMAIN },
    host: domain.host,
  };
});

export const POST = defineRoute('POST /api/settings/domains/:id/files', { feature: 'SETTINGS_DOMAINS', status: 201 }, async ({ input, params, request }) => {
  const domain = await requireDomainHost(params.id);
  const write = await readFileWrite(request, input as Record<string, unknown> | null);
  if (!write.path) throw new ApiError(400, 'path is required');
  if (!write.content) throw new ApiError(400, 'content or file is required');
  const { path, contentType, content } = write;
  return toFileDto(await asApiErrors(() => makeSiteConfig().files.create(domain.id, { path, contentType, content })));
});
