import { defineRoute, ApiError } from '@/lib/api/define-route';
import type { PaymentAccountDto } from '@/contracts/settings';
import '@/lib/adapters/payment/providers';
import {
  deletePaymentAccount,
  getPaymentAccount,
  getPaymentAccountCredentials,
  updatePaymentAccount,
} from '@/lib/payments/accounts';
import { toPaymentAccountDto } from '@/lib/payments/account-dto';
import {
  asOptionalBoolean,
  asSettings,
  asStringMap,
  assertProviderCredentials,
  requireName,
  toAccountApiError,
  withVerifiedPayPalMode,
} from '@/lib/payments/account-input';

async function loadDto(id: string): Promise<PaymentAccountDto> {
  const account = await getPaymentAccount(id);
  if (!account) throw new ApiError(404, 'Payment account not found');
  return toPaymentAccountDto(account, (await getPaymentAccountCredentials(id)) ?? {});
}

export const GET = defineRoute('GET /api/settings/payment/accounts/:id', { feature: 'PAYMENT' }, async ({ params }) =>
  loadDto(params.id ?? ''),
);

export const PATCH = defineRoute(
  'PATCH /api/settings/payment/accounts/:id',
  { feature: 'SETTINGS_PAYMENT' },
  async ({ params, input }): Promise<PaymentAccountDto> => {
    const id = params.id ?? '';
    const account = await getPaymentAccount(id);
    if (!account) throw new ApiError(404, 'Payment account not found');
    const body = (input ?? {}) as unknown as Record<string, unknown>;
    const name = body.name === undefined ? undefined : requireName(body.name);
    const credentials = asStringMap(body.credentials, 'credentials');
    const storedCredentials = (await getPaymentAccountCredentials(id)) ?? {};
    if (credentials !== undefined) assertProviderCredentials(account.provider, credentials, storedCredentials);
    const settings = await withVerifiedPayPalMode(
      account.provider,
      { credentials, settings: asSettings(body.settings) },
      { credentials: storedCredentials, settings: account.settings },
    );
    const isActive = asOptionalBoolean(body.isActive, 'isActive');

    await updatePaymentAccount(id, { name, credentials, settings, isActive }).catch(toAccountApiError);
    return loadDto(id);
  },
);

export const DELETE = defineRoute(
  'DELETE /api/settings/payment/accounts/:id',
  { feature: 'SETTINGS_PAYMENT', status: 204 },
  async ({ params }) => {
    const id = params.id ?? '';
    if (!(await getPaymentAccount(id))) throw new ApiError(404, 'Payment account not found');
    await deletePaymentAccount(id).catch(toAccountApiError);
    return null;
  },
);
