import { defineRoute, ApiError } from '@/lib/api/define-route';
import { DomainNotFoundError } from '@/modules/site-config/application/manage-domains.service';
import { sendDomainTestEmail } from '@/composition/domain-settings';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const POST = defineRoute('POST /api/settings/domains/:id/email/test', { feature: 'SETTINGS_DOMAINS' }, async ({ input, params }) => {
  const to = typeof input?.to === 'string' ? input.to.trim() : '';
  if (!EMAIL_RE.test(to)) throw new ApiError(400, 'A valid recipient email is required');
  try {
    return await sendDomainTestEmail(params.id ?? '', to);
  } catch (err) {
    if (err instanceof DomainNotFoundError) throw new ApiError(404, 'Domain not found');
    throw err;
  }
});
