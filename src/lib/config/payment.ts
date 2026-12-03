// Legacy tenant-wide payment config. Read only by the accounts migration and the legacy intent fallback;
// payment credentials now live in PaymentAccount rows.
import { getConfig } from './get-config';

export type PaymentProvider = string;

export const PAYMENT_KV_KEY = 'payment.config';

export interface PaymentProviderEntry {
  id: string;
  provider: PaymentProvider;
  name: string;
  credentials: string;
  settings: unknown | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PaymentKvConfig {
  providers: Partial<Record<PaymentProvider, PaymentProviderEntry>>;
}

export async function getPaymentConfigDoc(): Promise<PaymentKvConfig> {
  const stored = await getConfig<PaymentKvConfig>(PAYMENT_KV_KEY);
  if (!stored || typeof stored !== 'object' || !stored.providers) return { providers: {} };
  return stored;
}
