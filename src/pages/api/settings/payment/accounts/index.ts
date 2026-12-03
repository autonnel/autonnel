import { defineRoute, ApiError } from '@/lib/api/define-route';
import type { PaymentAccountDto } from '@/contracts/settings';
import { getProviderByDbKey } from '@/lib/adapters/payment/registry';
import '@/lib/adapters/payment/providers';
import { createPaymentAccount, getPaymentAccountCredentials, listPaymentAccounts } from '@/lib/payments/accounts';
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

export const GET = defineRoute('GET /api/settings/payment/accounts', { feature: 'PAYMENT' }, async ({ query }): Promise<PaymentAccountDto[]> => {
  const provider = query.get('provider')?.toUpperCase() || undefined;
  const accounts = await listPaymentAccounts(provider);
  return Promise.all(
    accounts.map(async (a) => toPaymentAccountDto(a, (await getPaymentAccountCredentials(a.id)) ?? {})),
  );
});

export const POST = defineRoute(
  'POST /api/settings/payment/accounts',
  { feature: 'SETTINGS_PAYMENT', status: 201 },
  async ({ input }): Promise<PaymentAccountDto> => {
    const body = (input ?? {}) as unknown as Record<string, unknown>;
    const provider = typeof body.provider === 'string' ? body.provider.toUpperCase() : '';
    if (!provider || !getProviderByDbKey(provider)) throw new ApiError(400, 'Invalid provider');
    const name = requireName(body.name);
    const credentials = asStringMap(body.credentials, 'credentials') ?? {};
    assertProviderCredentials(provider, credentials);
    const settings = await withVerifiedPayPalMode(provider, { credentials, settings: asSettings(body.settings) ?? {} });
    const isActive = asOptionalBoolean(body.isActive, 'isActive');

    const account = await createPaymentAccount({ provider, name, credentials, settings, isActive }).catch(toAccountApiError);
    return toPaymentAccountDto(account, credentials);
  },
);
