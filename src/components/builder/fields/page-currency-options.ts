const STORE_DEFAULT_LABEL = 'Store default';

// Regions already list exactly the currencies the commerce backend sells in.
// null while the regions are still loading.
export function currencyOptions(regionCurrencies: string[] | null, current = ''): { label: string; value: string }[] {
  const codes = [...new Set((regionCurrencies ?? []).map((c) => c.toUpperCase()))];
  const options = [{ label: STORE_DEFAULT_LABEL, value: '' }, ...codes.map((c) => ({ label: c, value: c }))];
  if (current && !codes.includes(current.toUpperCase())) {
    const label = regionCurrencies ? `${current} (not enabled in the commerce backend)` : current;
    options.push({ label, value: current });
  }
  return options;
}
