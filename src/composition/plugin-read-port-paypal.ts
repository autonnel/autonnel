import { getPaymentAccountCredentials, listPaymentAccounts } from '../lib/payments/accounts';
import { createPaymentProvider } from '../modules/payments/infra/providers/provider-factory';
import { TOKEN_EXPIRY_MARGIN_SECONDS, type PayPalProviderAdapter } from '../modules/payments/infra/providers/paypal-provider.adapter';
import type { PluginReadPaypalToken } from '../lib/plugins/types';

// One row per active PAYPAL account. A failure is reported on its row so one bad account does not hide the others.
export async function readPaypalAccessTokens(): Promise<PluginReadPaypalToken[]> {
  const accounts = (await listPaymentAccounts('PAYPAL')).filter((a) => a.isActive);
  return Promise.all(
    accounts.map(async (a): Promise<PluginReadPaypalToken> => {
      const settings = Object.fromEntries(Object.entries(a.settings).filter(([, v]) => typeof v === 'string')) as Record<string, string>;
      const mode = settings.mode === 'sandbox' ? 'sandbox' : 'live';
      const base = { accountId: a.id, name: a.name, mode } as const;
      try {
        const config = { ...settings, ...((await getPaymentAccountCredentials(a.id)) ?? {}) };
        const provider = createPaymentProvider('PAYPAL', config) as PayPalProviderAdapter;
        return { ...base, accessToken: await provider.issueAccessToken(), validForSeconds: TOKEN_EXPIRY_MARGIN_SECONDS, error: null };
      } catch (err) {
        return { ...base, accessToken: null, validForSeconds: 0, error: err instanceof Error ? err.message : String(err) };
      }
    }),
  );
}
