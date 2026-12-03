import type { TranslationKey } from '../translations';
import type { CheckoutField } from '@/scripts/checkout-fields';

export interface AddressOption {
  value: string;
  label: string;
}

const DEFAULT_COUNTRIES = [
  'US', 'CA', 'GB', 'AU', 'DE', 'FR', 'IT', 'ES', 'NL', 'BE', 'AT', 'CH', 'SE', 'NO', 'DK', 'FI', 'IE',
  'PL', 'RO', 'NZ', 'JP', 'SG', 'HK', 'MX', 'BR',
];

const ENGLISH_NAMES: Record<string, string> = {
  US: 'United States', CA: 'Canada', GB: 'United Kingdom', AU: 'Australia', DE: 'Germany', FR: 'France',
  IT: 'Italy', ES: 'Spain', NL: 'Netherlands', BE: 'Belgium', AT: 'Austria', CH: 'Switzerland', SE: 'Sweden',
  NO: 'Norway', DK: 'Denmark', FI: 'Finland', IE: 'Ireland', PL: 'Poland', RO: 'Romania', NZ: 'New Zealand',
  JP: 'Japan', SG: 'Singapore', HK: 'Hong Kong', MX: 'Mexico', BR: 'Brazil',
};

// Only languages spoken in essentially one market pick a default country; a German, French or
// Spanish page often sells to several countries, so those keep the historical US default.
const LANGUAGE_COUNTRY: Record<string, string> = { pl: 'PL', ro: 'RO' };

const US_STATES: AddressOption[] = [
  ['AL', 'Alabama'], ['AK', 'Alaska'], ['AZ', 'Arizona'], ['AR', 'Arkansas'], ['CA', 'California'],
  ['CO', 'Colorado'], ['CT', 'Connecticut'], ['DE', 'Delaware'], ['FL', 'Florida'], ['GA', 'Georgia'],
  ['HI', 'Hawaii'], ['ID', 'Idaho'], ['IL', 'Illinois'], ['IN', 'Indiana'], ['IA', 'Iowa'], ['KS', 'Kansas'],
  ['KY', 'Kentucky'], ['LA', 'Louisiana'], ['ME', 'Maine'], ['MD', 'Maryland'], ['MA', 'Massachusetts'],
  ['MI', 'Michigan'], ['MN', 'Minnesota'], ['MS', 'Mississippi'], ['MO', 'Missouri'], ['MT', 'Montana'],
  ['NE', 'Nebraska'], ['NV', 'Nevada'], ['NH', 'New Hampshire'], ['NJ', 'New Jersey'], ['NM', 'New Mexico'],
  ['NY', 'New York'], ['NC', 'North Carolina'], ['ND', 'North Dakota'], ['OH', 'Ohio'], ['OK', 'Oklahoma'],
  ['OR', 'Oregon'], ['PA', 'Pennsylvania'], ['RI', 'Rhode Island'], ['SC', 'South Carolina'],
  ['SD', 'South Dakota'], ['TN', 'Tennessee'], ['TX', 'Texas'], ['UT', 'Utah'], ['VT', 'Vermont'],
  ['VA', 'Virginia'], ['WA', 'Washington'], ['WV', 'West Virginia'], ['WI', 'Wisconsin'], ['WY', 'Wyoming'],
  ['DC', 'District of Columbia'],
].map(([value, label]) => ({ value, label }));

// Couriers and the COD address check read the county by name, so the name is the stored value.
const RO_COUNTIES: AddressOption[] = [
  'Alba', 'Arad', 'Argeș', 'Bacău', 'Bihor', 'Bistrița-Năsăud', 'Botoșani', 'Brăila', 'Brașov', 'București',
  'Buzău', 'Călărași', 'Caraș-Severin', 'Cluj', 'Constanța', 'Covasna', 'Dâmbovița', 'Dolj', 'Galați',
  'Giurgiu', 'Gorj', 'Harghita', 'Hunedoara', 'Ialomița', 'Iași', 'Ilfov', 'Maramureș', 'Mehedinți', 'Mureș',
  'Neamț', 'Olt', 'Prahova', 'Sălaj', 'Satu Mare', 'Sibiu', 'Suceava', 'Teleorman', 'Timiș', 'Tulcea',
  'Vâlcea', 'Vaslui', 'Vrancea',
].map((name) => ({ value: name, label: name }));

export type RegionRule =
  | { kind: 'select'; options: AddressOption[]; required: boolean | 'setting'; labelKey: TranslationKey; promptKey: TranslationKey }
  | { kind: 'text'; required: 'setting' }
  | { kind: 'none' };

const REGION_RULES: Record<string, RegionRule> = {
  US: { kind: 'select', options: US_STATES, required: 'setting', labelKey: 'address.stateLabel', promptKey: 'address.selectState' },
  RO: { kind: 'select', options: RO_COUNTIES, required: true, labelKey: 'address.countyLabel', promptKey: 'address.selectCounty' },
  PL: { kind: 'none' },
};

export function regionRule(country: string): RegionRule {
  return REGION_RULES[country] ?? { kind: 'text', required: 'setting' };
}

// The configured requirement for "state" only applies where the country has a free region field;
// a country without regions never asks for one and a country whose address needs one always does.
export function requiredForCountry(fields: CheckoutField[], country: string): CheckoutField[] {
  const rule = regionRule(country);
  const withoutState = fields.filter((field) => field !== 'state');
  if (rule.kind === 'none') return withoutState;
  if (rule.kind === 'select' && rule.required === true) return [...withoutState, 'state'];
  return fields;
}

export function formatPostalCode(country: string, value: string): string {
  const trimmed = value.trim();
  if (country === 'PL' && /^\d{5}$/.test(trimmed)) return `${trimmed.slice(0, 2)}-${trimmed.slice(2)}`;
  return value;
}

export function parseAllowedCountries(raw: string | undefined): string[] {
  if (!raw) return [];
  return [...new Set(raw.split(/[\s,;]+/).map((code) => code.trim().toUpperCase()).filter((code) => /^[A-Z]{2}$/.test(code)))];
}

function countryName(code: string, language: string): string {
  try {
    const name = new Intl.DisplayNames([language], { type: 'region' }).of(code);
    if (name && name !== code) return name;
  } catch {
    // Older runtimes without Intl.DisplayNames fall back to English names.
  }
  return ENGLISH_NAMES[code] ?? code;
}

export function countryOptions(language: string, allowed: string[]): AddressOption[] {
  const codes = allowed.length > 0 ? allowed : DEFAULT_COUNTRIES;
  return codes.map((code) => ({ value: code, label: countryName(code, language) }));
}

export function defaultCountry(language: string, allowed: string[]): string {
  if (allowed.length > 0) return allowed[0];
  return LANGUAGE_COUNTRY[language] ?? 'US';
}
