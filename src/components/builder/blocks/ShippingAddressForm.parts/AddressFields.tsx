import React from 'react';
import { scaledFontSize } from '../../TextField';
import { useTranslation } from '../../LanguageContext';
import type { AddressData } from './data';
import { formatPostalCode, regionRule, type AddressOption } from '../address-countries';
import { PlacesAddressInput } from '../PlacesAddressInput';
import { usePlacesAutocomplete, type FilledAddress, type PlaceSuggestion } from '../places-autocomplete';
import type { CheckoutField } from '@/scripts/checkout-fields';

type Translate = ReturnType<typeof useTranslation>;

export function AddressFields({
  data,
  setData,
  showDetailed,
  setShowDetailed,
  googleApiKey,
  onFill,
  inputStyle,
  borderColor,
  useGoogleAutocomplete,
  labelStyle,
  errorMsgStyle,
  getFieldStyle,
  validationErrors,
  poBoxFields,
  updateField,
  validatePoBox,
  detailGroupBackground = '#f9fafb',
  detailGroupPadding = 16,
  addressPlaceholder = 'Start typing your address…',
  addressDisclosure = 'always',
  requiredFields,
  countries,
  t,
}: {
  data: AddressData;
  setData: React.Dispatch<React.SetStateAction<AddressData>>;
  showDetailed: boolean;
  setShowDetailed: (value: boolean) => void;
  googleApiKey?: string;
  onFill: (address: FilledAddress, suggestion: PlaceSuggestion) => void;
  inputStyle: React.CSSProperties;
  borderColor: string;
  useGoogleAutocomplete: boolean;
  labelStyle: React.CSSProperties;
  errorMsgStyle: React.CSSProperties;
  getFieldStyle: (name: string) => React.CSSProperties;
  validationErrors: Set<string>;
  poBoxFields: Set<string>;
  updateField: (
    setData: React.Dispatch<React.SetStateAction<AddressData>>,
    name: keyof AddressData,
    value: string,
  ) => void;
  validatePoBox: (name: string, value: string) => void;
  detailGroupBackground?: string;
  detailGroupPadding?: number;
  addressPlaceholder?: string;
  addressDisclosure?: 'always' | 'on-focus';
  requiredFields: CheckoutField[];
  countries: AddressOption[];
  t: Translate;
}) {
  const places = usePlacesAutocomplete({ country: data.country, enabled: useGoogleAutocomplete, apiKey: googleApiKey });
  const isGoogleMapsAvailable = places.available;
  const region = regionRule(data.country);
  const stateRequired = region.kind === 'select' && region.required === true ? true : requiredFields.includes('state');
  const detailedVisible = showDetailed || addressDisclosure === 'always';
  const showCollapsedLine = addressDisclosure === 'on-focus' && !detailedVisible && !isGoogleMapsAvailable;
  return (
    <>
      {showCollapsedLine && (
        <div style={{ marginBottom: 16 }}>
          <label style={labelStyle}>{t('address.streetLabel')}</label>
          <input
            type="text"
            name="address1"
            value={data.address1}
            placeholder={addressPlaceholder}
            onChange={(e) => updateField(setData, 'address1', e.target.value)}
            onFocus={() => setShowDetailed(true)}
            style={getFieldStyle('address1')}
          />
        </div>
      )}

      {isGoogleMapsAvailable && (
        <div style={{ marginBottom: 16, position: 'relative' }}>
          <div style={{ position: 'relative' }}>
            <span
              style={{
                position: 'absolute',
                left: 14,
                top: '50%',
                transform: 'translateY(-50%)',
                pointerEvents: 'none',
                zIndex: 1,
              }}
            >
              📍
            </span>
            <PlacesAddressInput
              places={places}
              value={data.addressSearch}
              country={data.country}
              borderColor={borderColor}
              onChange={(e) => updateField(setData, 'addressSearch', e.target.value)}
              onFill={onFill}
              inputProps={{ name: 'addressSearch', placeholder: addressPlaceholder, style: { ...inputStyle, paddingLeft: 44 } }}
            />
          </div>
          {!detailedVisible && (
            <p style={{ fontSize: scaledFontSize(12), color: '#6b7280', marginTop: 6 }}>
              {t('address.autocompleteHint')}
            </p>
          )}
        </div>
      )}

      {detailedVisible && (
        <div style={{ background: detailGroupBackground, borderRadius: detailGroupPadding > 0 ? 10 : 0, padding: detailGroupPadding }}>
          <div style={{ marginBottom: 12 }}>
            <label style={labelStyle}>{t('address.streetLabel')}</label>
            <input
              type="text"
              name="address1"
              required
              value={data.address1}
              onChange={(e) => {
                updateField(setData, 'address1', e.target.value);
                validatePoBox('address1', e.target.value);
              }}
              style={getFieldStyle('address1')}
            />
            {(validationErrors.has('address1') || poBoxFields.has('address1')) && (
              <p style={errorMsgStyle}>
                {poBoxFields.has('address1')
                  ? t('validation.poBoxNotAllowed')
                  : t('validation.fieldRequired')}
              </p>
            )}
          </div>

          <div style={{ marginBottom: 12 }}>
            <label style={labelStyle}>{t('address.aptLabel')}</label>
            <input
              type="text"
              name="address2"
              value={data.address2}
              onChange={(e) => {
                updateField(setData, 'address2', e.target.value);
                validatePoBox('address2', e.target.value);
              }}
              style={{
                ...inputStyle,
                borderColor: poBoxFields.has('address2') ? '#ef4444' : borderColor,
              }}
            />
          </div>

          <div className="autonnel-form-grid-2" style={{ marginBottom: 12 }}>
            <div>
              <label style={labelStyle}>{t('address.cityLabel')}</label>
              <input
                type="text"
                name="city"
                required={requiredFields.includes('city')}
                value={data.city}
                onChange={(e) => updateField(setData, 'city', e.target.value)}
                style={getFieldStyle('city')}
              />
            </div>
            {region.kind !== 'none' && (
              <div>
                <label style={labelStyle}>{t(region.kind === 'select' ? region.labelKey : 'address.stateLabel')}</label>
                {region.kind === 'select' ? (
                  <select
                    name="state"
                    required={stateRequired}
                    value={data.state}
                    onChange={(e) => updateField(setData, 'state', e.target.value)}
                    style={getFieldStyle('state')}
                  >
                    <option value="">{t(region.promptKey)}</option>
                    {region.options.map((s) => (
                      <option key={s.value} value={s.value}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type="text"
                    name="state"
                    required={stateRequired}
                    value={data.state}
                    onChange={(e) => updateField(setData, 'state', e.target.value)}
                    style={getFieldStyle('state')}
                  />
                )}
              </div>
            )}
          </div>

          <div className="autonnel-form-grid-2">
            <div>
              <label style={labelStyle}>{t('address.zipLabel')}</label>
              <input
                type="text"
                name="postalCode"
                required={requiredFields.includes('postalCode')}
                value={data.postalCode}
                onChange={(e) => updateField(setData, 'postalCode', e.target.value)}
                onBlur={(e) => {
                  const formatted = formatPostalCode(data.country, e.target.value);
                  if (formatted !== e.target.value) updateField(setData, 'postalCode', formatted);
                }}
                style={getFieldStyle('postalCode')}
              />
            </div>
            <div>
              <label style={labelStyle}>{t('address.countryLabel')}</label>
              <select
                name="country"
                value={data.country}
                onChange={(e) => setData((prev) => ({ ...prev, country: e.target.value, state: '' }))}
                style={getFieldStyle('country')}
              >
                {countries.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
      )}

      {!detailedVisible && isGoogleMapsAvailable && (
        <button
          type="button"
          onClick={() => setShowDetailed(true)}
          style={{
            background: 'none',
            border: 'none',
            color: '#3b82f6',
            cursor: 'pointer',
            fontSize: scaledFontSize(13),
            padding: 0,
          }}
        >
          {t('address.manualEntry')}
        </button>
      )}
    </>
  );
}
