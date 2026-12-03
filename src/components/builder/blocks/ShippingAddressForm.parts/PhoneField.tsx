import React, { useEffect, useMemo, useState } from 'react';
import { apiCall } from '@/lib/api/client';
import { useLanguage } from '../../LanguageContext';
import { composePhone, countryFlag, dialCode, dialOptions, splitInternational } from '../phone-dial-codes';

let visitorCountryRequest: Promise<string | null> | null = null;

function visitorCountry(): Promise<string | null> {
  visitorCountryRequest ??= apiCall('GET /api/shop/geo', null)
    .then((res) => res.country)
    .catch(() => null);
  return visitorCountryRequest;
}

export function PhoneField({
  value,
  onChange,
  fallbackCountry,
  required,
  placeholder,
  fieldStyle,
  detectCountry,
}: {
  value: string;
  onChange: (value: string) => void;
  fallbackCountry: string;
  required: boolean;
  placeholder: string;
  fieldStyle: React.CSSProperties;
  detectCountry: boolean;
}) {
  const language = useLanguage();
  const options = useMemo(() => dialOptions(language), [language]);
  const [ipCountry, setIpCountry] = useState<string | null>(null);
  const [chosenCountry, setChosenCountry] = useState<string | null>(null);
  const [national, setNational] = useState('');

  useEffect(() => {
    if (!detectCountry) return;
    let live = true;
    void visitorCountry().then((country) => {
      if (live && country && dialCode(country)) setIpCountry(country);
    });
    return () => {
      live = false;
    };
  }, [detectCountry]);

  const country = [chosenCountry, ipCountry, fallbackCountry, 'US'].find((c) => c && dialCode(c))!;
  const composed = composePhone(country, national);

  useEffect(() => {
    if (composed !== value) onChange(composed);
  }, [composed]);

  const onNationalChange = (raw: string) => {
    const split = splitInternational(raw, country);
    if (split) {
      setChosenCountry(split.country);
      setNational(split.national);
    } else {
      setNational(raw);
    }
  };

  const { width: _width, ...boxStyle } = fieldStyle;

  return (
    <div style={{ display: 'flex', gap: 8 }}>
      <div
        style={{
          ...boxStyle,
          position: 'relative',
          flex: '0 0 auto',
          display: 'flex',
          alignItems: 'center',
          gap: 4,
          whiteSpace: 'nowrap',
        }}
      >
        <span aria-hidden="true">{countryFlag(country)}</span>
        <span aria-hidden="true">+{dialCode(country)}</span>
        <span aria-hidden="true" style={{ fontSize: '0.7em', opacity: 0.6 }}>▼</span>
        <select
          name="phoneCountry"
          aria-label="Country code"
          autoComplete="tel-country-code"
          value={country}
          onChange={(e) => setChosenCountry(e.target.value)}
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', opacity: 0, cursor: 'pointer', fontSize: 16 }}
        >
          {options.map((o) => (
            <option key={o.country} value={o.country}>
              {o.flag} {o.name} +{o.code}
            </option>
          ))}
        </select>
      </div>
      <input
        type="tel"
        name="phoneNational"
        data-field="phone"
        autoComplete="tel-national"
        placeholder={placeholder}
        required={required}
        value={national}
        onChange={(e) => onNationalChange(e.target.value)}
        style={{ ...fieldStyle, flex: '1 1 auto', minWidth: 0 }}
      />
      <input type="hidden" name="phone" value={composed} />
    </div>
  );
}
