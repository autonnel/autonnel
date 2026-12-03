import { describe, it, expect, vi } from 'vitest';
import { marketForCurrency, sellableMarkets, UnsupportedCurrencyError } from './checkout-market';

const env = { DEFAULT_COUNTRY: 'US', DEFAULT_CURRENCY: 'USD' };
const backend = async () => [
  { currencyCode: 'USD', countryCode: 'CA' },
  { currencyCode: 'EUR', countryCode: 'DE' },
  { currencyCode: 'ron', countryCode: 'ro' },
  { currencyCode: 'JPY', countryCode: 'JP' },
  { currencyCode: 'KWD', countryCode: 'KW' },
];

describe('marketForCurrency', () => {
  it('returns the default market for an empty or default currency without asking the backend', async () => {
    const read = vi.fn(backend);
    for (const c of ['', null, undefined, 'usd']) {
      expect(await marketForCurrency(c, read, env)).toEqual({ countryCode: 'US', currencyCode: 'USD' });
    }
    expect(read).not.toHaveBeenCalled();
  });

  it('prices a backend currency with the country the backend reports', async () => {
    expect(await marketForCurrency('eur', backend, env)).toEqual({ countryCode: 'DE', currencyCode: 'EUR' });
    expect(await marketForCurrency('RON', backend, env)).toEqual({ countryCode: 'RO', currencyCode: 'RON' });
  });

  it('rejects a currency the backend does not sell in', async () => {
    await expect(marketForCurrency('PLN', backend, env)).rejects.toThrow(UnsupportedCurrencyError);
    await expect(marketForCurrency('EUR', async () => null, env)).rejects.toThrow(/Unsupported checkout currency: EUR/);
  });

  it('rejects currencies without a two-digit minor unit because amounts are stored in 1/100 units', async () => {
    await expect(marketForCurrency('JPY', backend, env)).rejects.toThrow(UnsupportedCurrencyError);
    await expect(marketForCurrency('KWD', backend, env)).rejects.toThrow(UnsupportedCurrencyError);
    await expect(marketForCurrency('JPY', backend, env)).rejects.toThrow(/two decimal places/);
  });

  it('propagates a failed backend read', async () => {
    await expect(marketForCurrency('EUR', async () => { throw new Error('down'); }, env)).rejects.toThrow('down');
  });
});

describe('sellableMarkets', () => {
  it('lists the default market first and keeps its own country', async () => {
    expect(await sellableMarkets(backend, env)).toEqual([
      { countryCode: 'US', currencyCode: 'USD' },
      { countryCode: 'DE', currencyCode: 'EUR' },
      { countryCode: 'RO', currencyCode: 'RON' },
    ]);
  });
});
