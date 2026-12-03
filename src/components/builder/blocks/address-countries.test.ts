import { describe, expect, it } from 'vitest';
import {
  countryOptions,
  defaultCountry,
  formatPostalCode,
  parseAllowedCountries,
  regionRule,
  requiredForCountry,
} from './address-countries';

describe('address country rules', () => {
  it('uses a state list for the US, a required county list for Romania and no region for Poland', () => {
    expect(regionRule('US')).toMatchObject({ kind: 'select', required: 'setting' });
    const ro = regionRule('RO');
    expect(ro).toMatchObject({ kind: 'select', required: true, labelKey: 'address.countyLabel' });
    expect(ro.kind === 'select' && ro.options.map((o) => o.value)).toContain('Cluj');
    expect(ro.kind === 'select' && ro.options).toHaveLength(42);
    expect(regionRule('PL')).toEqual({ kind: 'none' });
    expect(regionRule('DE')).toEqual({ kind: 'text', required: 'setting' });
  });

  it('adjusts the required state field to the country', () => {
    expect(requiredForCountry(['address1', 'city', 'state', 'postalCode'], 'PL')).toEqual(['address1', 'city', 'postalCode']);
    expect(requiredForCountry(['address1', 'city', 'postalCode'], 'RO')).toEqual(['address1', 'city', 'postalCode', 'state']);
    expect(requiredForCountry(['address1', 'city', 'postalCode'], 'US')).toEqual(['address1', 'city', 'postalCode']);
    expect(requiredForCountry(['address1', 'state'], 'DE')).toEqual(['address1', 'state']);
  });

  it('formats Polish postal codes and leaves others alone', () => {
    expect(formatPostalCode('PL', '00001')).toBe('00-001');
    expect(formatPostalCode('PL', '00-001')).toBe('00-001');
    expect(formatPostalCode('RO', '010011')).toBe('010011');
    expect(formatPostalCode('US', '10001')).toBe('10001');
  });

  it('parses allowed countries and picks the default country', () => {
    expect(parseAllowedCountries(' pl, RO;ro  x1 , DEU ')).toEqual(['PL', 'RO']);
    expect(parseAllowedCountries(undefined)).toEqual([]);
    expect(defaultCountry('en', ['RO', 'PL'])).toBe('RO');
    expect(defaultCountry('pl', [])).toBe('PL');
    expect(defaultCountry('ro', [])).toBe('RO');
    expect(defaultCountry('de', [])).toBe('US');
  });

  it('names countries in the page language and limits them to the allowed list', () => {
    expect(countryOptions('pl', ['PL', 'RO'])).toEqual([{ value: 'PL', label: 'Polska' }, { value: 'RO', label: 'Rumunia' }]);
    expect(countryOptions('ro', ['RO'])).toEqual([{ value: 'RO', label: 'România' }]);
    const all = countryOptions('en', []);
    expect(all.find((c) => c.value === 'PL')?.label).toBe('Poland');
    expect(all[0]).toEqual({ value: 'US', label: 'United States' });
  });
});
