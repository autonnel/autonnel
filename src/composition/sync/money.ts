// ISO 4217 minor-unit exponents that are not 2. Everything else is 2.
const EXPONENTS: Record<string, number> = {
  BIF: 0, CLP: 0, DJF: 0, GNF: 0, ISK: 0, JPY: 0, KMF: 0, KRW: 0, PYG: 0, RWF: 0,
  UGX: 0, UYI: 0, VND: 0, VUV: 0, XAF: 0, XOF: 0, XPF: 0,
  BHD: 3, IQD: 3, JOD: 3, KWD: 3, LYD: 3, OMR: 3, TND: 3,
  CLF: 4, UYW: 4,
};

const STORED_EXPONENT = 2;

export function isoExponent(currency: string): number {
  return EXPONENTS[currency.toUpperCase()] ?? 2;
}

// autonnel stores every amount in hundredths of the major unit regardless of currency (payment
// adapters and ad insights both scale by 100), so JPY 1000 is stored as 100000.
export function toIsoMinor(storedMinor: number, currency: string): number {
  const shift = isoExponent(currency) - STORED_EXPONENT;
  if (shift === 0) return storedMinor;
  if (shift > 0) return storedMinor * 10 ** shift;
  return Math.round(storedMinor / 10 ** -shift);
}
