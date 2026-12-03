import { defineRoute, ApiError } from '@/lib/api/define-route';
import { getCurrencySettings, saveCurrencySettings, isIsoCurrency, type CurrencySettings } from '@/lib/currency/settings';
import { createLogger } from '@/lib/logger';
import { currenciesInUse, rateInfo, refreshAutoRates } from '@/lib/currency/rates';
import type { CurrencyWire } from '@/contracts/settings';

const log = createLogger('CurrencySettings');

export async function buildPayload(): Promise<CurrencyWire> {
  const settings = await getCurrencySettings();
  const today = new Date().toISOString().slice(0, 10);
  const used = await currenciesInUse();
  const currencies = [...new Set([...used, ...Object.keys(settings.manualRates)])].sort();
  const rows = await Promise.all(
    currencies.map(async (currency) => {
      const info = await rateInfo(today, currency, settings.reportingCurrency);
      return { currency, rate: info?.rate ?? null, date: info?.date ?? null };
    }),
  );
  return { settings, rows };
}

function parse(input: unknown): CurrencySettings {
  const s = (input as { settings?: Record<string, unknown> } | null)?.settings;
  if (!s || typeof s !== 'object') throw new ApiError(400, 'settings is required');
  if (!isIsoCurrency(s.reportingCurrency)) throw new ApiError(400, 'Unknown reporting currency');
  if (s.mode !== 'auto' && s.mode !== 'manual') throw new ApiError(400, 'Invalid mode');
  const raw = s.manualRates ?? {};
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new ApiError(400, 'Invalid manual rates');
  const manualRates: Record<string, number> = {};
  for (const [code, rate] of Object.entries(raw)) {
    if (!isIsoCurrency(code)) throw new ApiError(400, `Unknown currency ${code}`);
    if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) throw new ApiError(400, `Rate for ${code} must be positive`);
    manualRates[code] = rate;
  }
  return { reportingCurrency: s.reportingCurrency, mode: s.mode, manualRates };
}

export const GET = defineRoute('GET /api/analytics/currency', { feature: 'SETTINGS_CURRENCY' }, async () => buildPayload());

export const PUT = defineRoute('PUT /api/analytics/currency', { feature: 'SETTINGS_CURRENCY' }, async ({ input }) => {
  const settings = parse(input);
  if (settings.mode === 'auto') {
    const stored = await getCurrencySettings();
    if (stored.reportingCurrency !== settings.reportingCurrency) settings.manualRates = {};
  }
  await saveCurrencySettings(settings);
  if (settings.mode === 'auto') {
    await refreshAutoRates().catch((err) => log.error('rate refresh after save failed', { error: err instanceof Error ? err.message : String(err) }));
  }
  return buildPayload();
});
