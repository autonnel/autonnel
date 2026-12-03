import { defineRoute, ApiError } from '@/lib/api/define-route';
import { toDomainDto } from '@/composition/domain-dto';
import { DomainNotFoundError } from '@/modules/site-config/application/manage-domains.service';
import { DomainSettingsInputError, saveDomainStorage } from '@/composition/domain-settings';

export const PUT = defineRoute('PUT /api/settings/domains/:id/storage', { feature: 'SETTINGS_DOMAINS' }, async ({ input, params }) => {
  const id = params.id;
  if (!id) throw new ApiError(400, 'Domain id is required');
  if (!input || typeof input !== 'object') throw new ApiError(400, 'Invalid body');
  try {
    return toDomainDto(await saveDomainStorage(id, input));
  } catch (err) {
    if (err instanceof DomainSettingsInputError) throw new ApiError(400, err.message);
    if (err instanceof DomainNotFoundError) throw new ApiError(404, 'Domain not found');
    throw err;
  }
});
