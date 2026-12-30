import { describe, it, expect } from 'vitest';
import { currencyOptions } from './page-currency-options';

describe('currencyOptions', () => {
  it('offers the store default plus every region currency', () => {
    expect(currencyOptions(['USD', 'eur', 'RON']).map((o) => o.value)).toEqual(['', 'USD', 'EUR', 'RON']);
  });

  it('keeps a saved currency the backend no longer sells and flags it', () => {
    const options = currencyOptions(['USD', 'EUR'], 'RON');
    expect(options.at(-1)).toEqual({ label: 'RON (not enabled in the commerce backend)', value: 'RON' });
  });

  it('does not flag the saved currency while regions are loading', () => {
    expect(currencyOptions(null, 'RON').at(-1)).toEqual({ label: 'RON', value: 'RON' });
  });
});
