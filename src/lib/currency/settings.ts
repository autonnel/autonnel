import { getConfig, setConfig } from '@/lib/config/get-config';

export interface CurrencySettings {
  reportingCurrency: string;
  mode: 'auto' | 'manual';
  manualRates: Record<string, number>;
}

export const CURRENCY_CONFIG_KEY = 'currency.settings';

export const DEFAULT_CURRENCY_SETTINGS: CurrencySettings = { reportingCurrency: 'USD', mode: 'auto', manualRates: {} };

export async function getCurrencySettings(): Promise<CurrencySettings> {
  const stored = await getConfig<Partial<CurrencySettings>>(CURRENCY_CONFIG_KEY);
  return {
    reportingCurrency: stored?.reportingCurrency || DEFAULT_CURRENCY_SETTINGS.reportingCurrency,
    mode: stored?.mode === 'manual' ? 'manual' : 'auto',
    manualRates: stored?.manualRates ?? {},
  };
}

export async function saveCurrencySettings(s: CurrencySettings): Promise<void> {
  await setConfig(CURRENCY_CONFIG_KEY, s);
}

export function isIsoCurrency(code: unknown): code is string {
  return typeof code === 'string' && /^[A-Z]{3}$/.test(code) && Intl.supportedValuesOf('currency').includes(code);
}
