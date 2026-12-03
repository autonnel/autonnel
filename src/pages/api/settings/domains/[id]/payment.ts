import { defineRoute, ApiError } from '@/lib/api/define-route';
import { getProviderByDbKey } from '@/lib/adapters/payment/registry';
import { PaymentBindingError, setDomainBinding } from '@/lib/payments/accounts';
import { domainExists, getDomainPaymentView } from '@/lib/payments/domain-payment-view';

async function viewOr404(id: string) {
  const view = await getDomainPaymentView(id);
  if (!view) throw new ApiError(404, 'Domain not found');
  return view;
}

function parseSettings(value: unknown): Record<string, string> {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new ApiError(400, 'settings must be an object');
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value)) {
    if (typeof v !== 'string') throw new ApiError(400, `settings.${k} must be a string`);
    out[k] = v;
  }
  return out;
}

export const GET = defineRoute('GET /api/settings/domains/:id/payment', { feature: 'SETTINGS_DOMAINS' }, async ({ params }) => {
  return viewOr404(params.id ?? '');
});

export const PUT = defineRoute('PUT /api/settings/domains/:id/payment', { feature: 'SETTINGS_PAYMENT' }, async ({ input, params }) => {
  const id = params.id ?? '';
  const body = (input ?? {}) as { provider?: unknown; accountId?: unknown; settings?: unknown };
  if (typeof body.provider !== 'string' || !getProviderByDbKey(body.provider)) throw new ApiError(400, 'Unknown payment provider');
  if (body.accountId !== null && typeof body.accountId !== 'string') throw new ApiError(400, 'accountId must be a string or null');
  const settings = parseSettings(body.settings);
  if (!(await domainExists(id))) throw new ApiError(404, 'Domain not found');

  try {
    await setDomainBinding(id, body.provider, body.accountId === null ? null : { accountId: body.accountId, settings });
  } catch (err) {
    if (!(err instanceof PaymentBindingError)) throw err;
    if (err.code === 'DOMAIN_NOT_FOUND') throw new ApiError(404, 'Domain not found');
    throw new ApiError(422, err.code, err.field ? { field: err.field } : undefined);
  }
  return viewOr404(id);
});
