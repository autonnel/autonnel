import { defineRoute, ApiError } from '@/lib/api/define-route';
import { DomainNotFoundError } from '@/modules/site-config/application/manage-domains.service';
import { DomainSettingsInputError, getDomainEmailTransport, saveDomainEmailTransport } from '@/composition/domain-settings';

function mapError(err: unknown): never {
  if (err instanceof DomainSettingsInputError) throw new ApiError(400, err.message);
  if (err instanceof DomainNotFoundError) throw new ApiError(404, 'Domain not found');
  throw err;
}

export const GET = defineRoute('GET /api/settings/domains/:id/email', { feature: 'SETTINGS_DOMAINS' }, async ({ params }) => {
  return getDomainEmailTransport(params.id ?? '').catch(mapError);
});

export const PUT = defineRoute('PUT /api/settings/domains/:id/email', { feature: 'SETTINGS_DOMAINS' }, async ({ input, params }) => {
  return saveDomainEmailTransport(params.id ?? '', input ?? { provider: null }).catch(mapError);
});
