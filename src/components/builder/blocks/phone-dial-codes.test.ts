import { describe, expect, it } from 'vitest';
import { composePhone, countryFlag, dialCode, dialOptions, splitInternational } from './phone-dial-codes';

describe('phone dial codes', () => {
  it('composes an international number and drops the trunk zero', () => {
    expect(composePhone('GB', '07700 900123')).toBe('+44 7700 900123');
    expect(composePhone('US', '(555) 123-4567')).toBe('+1 (555) 123-4567');
    expect(composePhone('IT', '06 1234 5678')).toBe('+39 06 1234 5678');
    expect(composePhone('RO', '  ')).toBe('');
    expect(composePhone('DE', '0')).toBe('');
  });

  it('splits a pasted international number onto its country', () => {
    expect(splitInternational('+44 7700 900123', 'US')).toEqual({ country: 'GB', national: '7700900123' });
    expect(splitInternational('0040712345678', 'US')).toEqual({ country: 'RO', national: '712345678' });
    expect(splitInternational('+1 416 555 0100', 'CA')).toEqual({ country: 'CA', national: '4165550100' });
    expect(splitInternational('+1 212 555 0100', 'DE')).toEqual({ country: 'US', national: '2125550100' });
    expect(splitInternational('+1 876 555 0100', 'US')).toEqual({ country: 'JM', national: '5550100' });
    expect(splitInternational('0712 345 678', 'RO')).toBeNull();
  });

  it('lists every country with a flag, sorted by localized name', () => {
    const options = dialOptions('en');
    expect(options.find((o) => o.country === 'PL')).toMatchObject({ code: '48', name: 'Poland', flag: countryFlag('PL') });
    const names = options.map((o) => o.name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, 'en')));
    expect(dialCode('ZZ')).toBeUndefined();
  });
});
