import { defineRoute, ApiError } from '@/lib/api/define-route';
import { makeSiteConfig } from '@/composition/make-site-config';
import { DomainNotFoundError, PrimaryDomainRemovalError } from '@/modules/site-config/application/manage-domains.service';
import { toDomainDto as toDto } from '@/composition/domain-dto';

export const PUT = defineRoute('PUT /api/settings/domains/:id', { feature: 'SETTINGS_DOMAINS' }, async ({ input, params }) => {
  const id = params.id;
  if (!id) throw new ApiError(400, 'Domain id is required');
  const { domains } = makeSiteConfig();
  try {
    if (input?.identity) {
      try {
        return toDto(await domains.updateIdentity(id, input.identity));
      } catch (err) {
        if (err instanceof DomainNotFoundError) throw err;
        throw new ApiError(400, (err as Error).message);
      }
    }
    if (input?.isPrimary) return toDto(await domains.setPrimary(id));
    const existing = (await domains.list()).find((d) => d.id === id);
    if (!existing) throw new ApiError(404, 'Domain not found');
    return toDto(existing);
  } catch (err) {
    if (err instanceof DomainNotFoundError) throw new ApiError(404, 'Domain not found');
    throw err;
  }
});

export const DELETE = defineRoute('DELETE /api/settings/domains/:id', { feature: 'SETTINGS_DOMAINS' }, async ({ params }) => {
  const id = params.id;
  if (!id) throw new ApiError(400, 'Domain id is required');
  const { domains } = makeSiteConfig();
  try {
    await domains.remove(id);
  } catch (err) {
    if (err instanceof DomainNotFoundError) throw new ApiError(404, 'Domain not found');
    if (err instanceof PrimaryDomainRemovalError) throw new ApiError(400, err.message);
    throw err;
  }
  return { success: true } as const;
});
