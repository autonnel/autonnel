// Order and payment amounts are stored in 1/100 units, so a page can only sell in currencies
// whose minor unit is exactly two digits (no JPY, no KWD).
export function hasCentMinorUnit(currencyCode: string): boolean {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency: currencyCode }).resolvedOptions().maximumFractionDigits === 2;
  } catch {
    return false;
  }
}
