// Calling codes by ISO-3166 alpha-2. NANP territories with a single area code carry it, so a buyer
// there types the seven-digit local number; the US, Canada, Puerto Rico and the Dominican Republic
// have several area codes and keep plain +1.
const DIAL_CODES: Record<string, string> = {
  AD: '376', AE: '971', AF: '93', AG: '1268', AI: '1264', AL: '355', AM: '374', AO: '244', AR: '54',
  AS: '1684', AT: '43', AU: '61', AW: '297', AX: '358', AZ: '994', BA: '387', BB: '1246', BD: '880',
  BE: '32', BF: '226', BG: '359', BH: '973', BI: '257', BJ: '229', BL: '590', BM: '1441', BN: '673',
  BO: '591', BQ: '599', BR: '55', BS: '1242', BT: '975', BW: '267', BY: '375', BZ: '501', CA: '1',
  CC: '61', CD: '243', CF: '236', CG: '242', CH: '41', CI: '225', CK: '682', CL: '56', CM: '237',
  CN: '86', CO: '57', CR: '506', CU: '53', CV: '238', CW: '599', CX: '61', CY: '357', CZ: '420',
  DE: '49', DJ: '253', DK: '45', DM: '1767', DO: '1', DZ: '213', EC: '593', EE: '372', EG: '20',
  EH: '212', ER: '291', ES: '34', ET: '251', FI: '358', FJ: '679', FK: '500', FM: '691', FO: '298',
  FR: '33', GA: '241', GB: '44', GD: '1473', GE: '995', GF: '594', GG: '44', GH: '233', GI: '350',
  GL: '299', GM: '220', GN: '224', GP: '590', GQ: '240', GR: '30', GT: '502', GU: '1671', GW: '245',
  GY: '592', HK: '852', HN: '504', HR: '385', HT: '509', HU: '36', ID: '62', IE: '353', IL: '972',
  IM: '44', IN: '91', IO: '246', IQ: '964', IR: '98', IS: '354', IT: '39', JE: '44', JM: '1876',
  JO: '962', JP: '81', KE: '254', KG: '996', KH: '855', KI: '686', KM: '269', KN: '1869', KP: '850',
  KR: '82', KW: '965', KY: '1345', KZ: '7', LA: '856', LB: '961', LC: '1758', LI: '423', LK: '94',
  LR: '231', LS: '266', LT: '370', LU: '352', LV: '371', LY: '218', MA: '212', MC: '377', MD: '373',
  ME: '382', MF: '590', MG: '261', MH: '692', MK: '389', ML: '223', MM: '95', MN: '976', MO: '853',
  MP: '1670', MQ: '596', MR: '222', MS: '1664', MT: '356', MU: '230', MV: '960', MW: '265', MX: '52',
  MY: '60', MZ: '258', NA: '264', NC: '687', NE: '227', NF: '672', NG: '234', NI: '505', NL: '31',
  NO: '47', NP: '977', NR: '674', NU: '683', NZ: '64', OM: '968', PA: '507', PE: '51', PF: '689',
  PG: '675', PH: '63', PK: '92', PL: '48', PM: '508', PR: '1', PS: '970', PT: '351', PW: '680',
  PY: '595', QA: '974', RE: '262', RO: '40', RS: '381', RU: '7', RW: '250', SA: '966', SB: '677',
  SC: '248', SD: '249', SE: '46', SG: '65', SH: '290', SI: '386', SJ: '47', SK: '421', SL: '232',
  SM: '378', SN: '221', SO: '252', SR: '597', SS: '211', ST: '239', SV: '503', SX: '1721', SY: '963',
  SZ: '268', TC: '1649', TD: '235', TG: '228', TH: '66', TJ: '992', TK: '690', TL: '670', TM: '993',
  TN: '216', TO: '676', TR: '90', TT: '1868', TV: '688', TW: '886', TZ: '255', UA: '380', UG: '256',
  US: '1', UY: '598', UZ: '998', VA: '39', VC: '1784', VE: '58', VG: '1284', VI: '1340', VN: '84',
  VU: '678', WF: '681', WS: '685', XK: '383', YE: '967', YT: '262', ZA: '27', ZM: '260', ZW: '263',
};

// Which country a pasted number lands on when several share its calling code.
const PRIMARY_FOR_CODE: Record<string, string> = {
  '1': 'US', '7': 'RU', '39': 'IT', '44': 'GB', '47': 'NO', '61': 'AU', '212': 'MA', '262': 'RE',
  '358': 'FI', '590': 'GP', '599': 'CW',
};

// Italian numbering keeps its leading 0 after the country code; everywhere else it is a trunk prefix.
const KEEPS_LEADING_ZERO = new Set(['IT', 'SM', 'VA']);

export interface DialOption {
  country: string;
  code: string;
  flag: string;
  name: string;
}

export function dialCode(country: string): string | undefined {
  return DIAL_CODES[country];
}

export function countryFlag(country: string): string {
  return String.fromCodePoint(...[...country].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
}

function regionName(names: Intl.DisplayNames | null, code: string): string {
  try {
    const name = names?.of(code);
    if (name && name !== code) return name;
  } catch {
    // Unknown region codes fall back to the code itself.
  }
  return code;
}

export function dialOptions(language: string): DialOption[] {
  let names: Intl.DisplayNames | null = null;
  try {
    names = new Intl.DisplayNames([language], { type: 'region' });
  } catch {
    names = null;
  }
  return Object.entries(DIAL_CODES)
    .map(([country, code]) => ({ country, code, flag: countryFlag(country), name: regionName(names, country) }))
    .sort((a, b) => a.name.localeCompare(b.name, language));
}

// A number typed or autofilled in international form (+44 7700 900123, 0044...) picks its own country.
export function splitInternational(
  raw: string,
  current: string,
): { country: string; national: string } | null {
  const trimmed = raw.trim();
  const prefix = trimmed.startsWith('+') ? 1 : trimmed.startsWith('00') ? 2 : 0;
  if (!prefix) return null;
  const digits = trimmed.slice(prefix).replace(/\D/g, '');
  if (!digits) return null;
  let best = '';
  for (const code of new Set(Object.values(DIAL_CODES))) {
    if (code.length > best.length && digits.startsWith(code)) best = code;
  }
  if (!best) return null;
  const country = DIAL_CODES[current] === best ? current : (PRIMARY_FOR_CODE[best] ?? firstCountryFor(best));
  return { country, national: digits.slice(best.length) };
}

function firstCountryFor(code: string): string {
  return Object.keys(DIAL_CODES).find((country) => DIAL_CODES[country] === code)!;
}

export function composePhone(country: string, national: string): string {
  const code = DIAL_CODES[country];
  let local = national.trim();
  if (!local) return '';
  if (!code) return local;
  if (!KEEPS_LEADING_ZERO.has(country)) local = local.replace(/^0+/, '');
  return local ? `+${code} ${local}` : '';
}
