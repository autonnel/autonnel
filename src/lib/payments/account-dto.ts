import type { PaymentAccountDto } from '@/contracts/settings';
import { getProviderByDbKey, isSecretField } from '@/lib/adapters/payment/registry';
import type { PaymentAccountPublic } from './accounts';

export const MASKED = '****';

// Form fields marked secret and keys no current form knows about (tokens, old fields) are masked;
// binding fields are non-secret by contract, which keeps a legacy account-level siteId readable.
export function maskAccountCredentials(provider: string, credentials: Record<string, string>): Record<string, string> {
  const reg = getProviderByDbKey(provider);
  const plain = new Set([
    ...(reg?.formFields ?? []).filter((f) => !isSecretField(f)).map((f) => f.key),
    ...(reg?.bindingFields ?? []).map((f) => f.key),
  ]);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(credentials)) out[k] = plain.has(k) ? v : v ? MASKED : '';
  return out;
}

export function toPaymentAccountDto(account: PaymentAccountPublic, credentials: Record<string, string>): PaymentAccountDto {
  return {
    id: account.id,
    provider: account.provider,
    name: account.name,
    settings: account.settings,
    isActive: account.isActive,
    boundDomains: account.boundDomains,
    credentials: maskAccountCredentials(account.provider, credentials),
  };
}
