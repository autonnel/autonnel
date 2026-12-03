import React, { useEffect, useState } from 'react';
import { createColorField } from '../ColorField';
import { createTextField, scaledFontSize, type TextFieldValue } from '../TextField';
import { SectionTitle, type TitleIconType } from '../SectionTitle';
import { useLanguage, useTranslation } from '../LanguageContext';
import {
  addressRequiredFields,
  addressRequirementDefaults,
  addressRequirementFields,
  allowedCountriesField,
  useRequiredCheckoutFields,
  type AddressRequirementProps,
} from './checkout-field-requirements';
import { PlacesAddressInput } from './PlacesAddressInput';
import type { FilledAddress } from './places-autocomplete';
import {
  countryOptions,
  defaultCountry,
  formatPostalCode,
  parseAllowedCountries,
  regionRule,
  requiredForCountry,
} from './address-countries';

export interface StandaloneShippingFormProps extends AddressRequirementProps {
  sectionTitle?: string | TextFieldValue;
  titleIcon?: TitleIconType;
  type?: 'shipping' | 'billing' | 'both';
  backgroundColor?: string;
  borderColor?: string;
  padding?: number;
  // Comma-separated ISO country codes; empty offers the default list.
  allowedCountries?: string;
  puck?: { isEditing?: boolean };
}

interface AddressData {
  address1: string;
  address2: string;
  city: string;
  state: string;
  postalCode: string;
  country: string;
}

const PO_BOX_REGEX =
  /(?:^|\s|,)(?:p\.?\s*o\.?\s*box|p\.?\s*o\.?\s*b\.?(?:\s|$|[0-9#])|post\s+office\s+box)/i;

const DANGER = '#ef4444';
const INK = '#333333';

const blankAddress = (country: string): AddressData => ({
  address1: '',
  address2: '',
  city: '',
  state: '',
  postalCode: '',
  country,
});

const withAlpha = (set: Set<string>, key: string, add: boolean): Set<string> => {
  const copy = new Set(set);
  if (add) copy.add(key);
  else copy.delete(key);
  return copy;
};

const focusByName = (name: string) => {
  const node = document.querySelector<HTMLElement>(`[name="${name}"]`);
  if (!node) return;
  node.scrollIntoView({ behavior: 'smooth', block: 'center' });
  node.focus();
};

export function StandaloneShippingForm(props: StandaloneShippingFormProps) {
  const {
    sectionTitle = { text: 'Shipping Address', color: INK, fontSize: 15 },
    type = 'shipping',
    backgroundColor = '#ffffff',
    borderColor = '#cccccc',
    padding = 24,
  } = props;
  const t = useTranslation();
  const language = useLanguage();
  const allowed = parseAllowedCountries(props.allowedCountries);
  const countries = countryOptions(language, allowed);
  const fallbackCountry = defaultCountry(language, allowed);
  const [shipping, setShipping] = useState<AddressData>(() => blankAddress(fallbackCountry));
  const [billing, setBilling] = useState<AddressData>(() => blankAddress(fallbackCountry));

  const requiredFields = requiredForCountry(addressRequiredFields(props), shipping.country);
  useRequiredCheckoutFields(requiredFields);

  const countryKey = countries.map((c) => c.value).join(',');
  useEffect(() => {
    const keep = (prev: AddressData) =>
      countries.some((c) => c.value === prev.country) ? prev : { ...prev, country: fallbackCountry, state: '' };
    setShipping(keep);
    setBilling(keep);
  }, [countryKey, fallbackCountry]);
  const [reuseShipping, setReuseShipping] = useState(true);
  const [errors, setErrors] = useState<Set<string>>(new Set());
  const [poBoxHits, setPoBoxHits] = useState<Set<string>>(new Set());

  useEffect(() => {
    const onValidationError = (event: Event) => {
      const detail = (event as CustomEvent).detail || {};
      const found = new Set<string>();

      if (detail.poBox) {
        found.add('address1');
      } else {
        requiredFields.forEach((field) => {
          if (!String(shipping[field as keyof AddressData] ?? '').trim()) found.add(field);
        });
      }

      if (found.size === 0) return;

      setErrors(found);
      if (detail.poBox) setPoBoxHits((prev) => withAlpha(prev, 'address1', true));

      const target = [...found][0];
      window.setTimeout(() => focusByName(target), 100);
    };

    const evt = 'autonnel:formValidationError';
    window.addEventListener(evt, onValidationError);
    return () => window.removeEventListener(evt, onValidationError);
  }, [shipping, requiredFields.join(',')]);

  useEffect(() => {
    const billingPayload =
      type === 'both' ? (reuseShipping ? shipping : billing) : undefined;
    window.dispatchEvent(
      new CustomEvent('autonnel:standaloneAddressChange', {
        detail: {
          type,
          shipping,
          billing: billingPayload,
          sameAsBilling: reuseShipping,
        },
      }),
    );
  }, [shipping, billing, reuseShipping, type]);

  const editField = (
    e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>,
    forBilling = false,
  ) => {
    const { name, value } = e.target;

    setErrors((prev) => (prev.has(name) ? withAlpha(prev, name, false) : prev));

    if (name === 'address1' || name === 'address2') {
      setPoBoxHits((prev) => withAlpha(prev, name, PO_BOX_REGEX.test(value)));
    }

    const apply = forBilling ? setBilling : setShipping;
    apply((prev) => (name === 'country' ? { ...prev, country: value, state: '' } : { ...prev, [name]: value }));
  };

  const normalizePostal = (forBilling: boolean) => {
    const apply = forBilling ? setBilling : setShipping;
    apply((prev) => {
      const postalCode = formatPostalCode(prev.country, prev.postalCode);
      return postalCode === prev.postalCode ? prev : { ...prev, postalCode };
    });
  };

  const fillAddress = (filled: FilledAddress, forBilling: boolean) => {
    setErrors((prev) => {
      const next = new Set(prev);
      for (const [name, value] of Object.entries(filled)) if (value) next.delete(name);
      return next;
    });
    setPoBoxHits((prev) => withAlpha(prev, 'address1', PO_BOX_REGEX.test(filled.address1)));
    const apply = forBilling ? setBilling : setShipping;
    apply((prev) => ({ ...prev, ...filled }));
  };

  const baseInput: React.CSSProperties = {
    width: '100%',
    padding: '8px 10px',
    borderRadius: 4,
    border: '1px solid ' + borderColor,
    fontSize: scaledFontSize(14),
    fontFamily: 'inherit',
    color: INK,
    background: 'white',
    outline: 'none',
    transition: 'border-color 0.2s',
    boxSizing: 'border-box',
  };

  const highlightIf = (flag: boolean): React.CSSProperties => ({
    ...baseInput,
    borderColor: flag ? DANGER : borderColor,
  });

  const requiredInput = (name: string): React.CSSProperties =>
    highlightIf(errors.has(name) || poBoxHits.has(name));

  const errorText: React.CSSProperties = {
    color: DANGER,
    fontSize: scaledFontSize(12),
    marginTop: 4,
  };

  const labelText: React.CSSProperties = {
    display: 'block',
    fontSize: scaledFontSize(13),
    fontWeight: 'var(--autonnel-label-fw, 700)' as React.CSSProperties['fontWeight'],
    color: INK,
    marginBottom: 4,
  };

  const fieldError = (message: string) => <p style={errorText}>{message}</p>;

  const stateRequired = (country: string) => {
    const rule = regionRule(country);
    if (rule.kind === 'none') return false;
    return rule.kind === 'select' && rule.required === true ? true : requiredFields.includes('state');
  };

  const stateControl = (data: AddressData, onChange: AddressHandler) => {
    const rule = regionRule(data.country);
    if (rule.kind === 'select') {
      return (
        <select
          name="state"
          value={data.state}
          onChange={onChange}
          required={stateRequired(data.country)}
          style={requiredInput('state')}
        >
          <option value="">{t(rule.promptKey)}</option>
          {rule.options.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </select>
      );
    }
    return (
      <input
        type="text"
        name="state"
        value={data.state}
        onChange={onChange}
        placeholder={t('address.stateProvince')}
        required={stateRequired(data.country)}
        style={requiredInput('state')}
      />
    );
  };

  const addressFields = (data: AddressData, onChange: AddressHandler, forBilling: boolean) => {
    const a1HasPoBox = poBoxHits.has('address1');
    const a2HasPoBox = poBoxHits.has('address2');
    const poBoxMessage = t('validation.poBoxNotAllowed');
    const requiredMessage = t('validation.fieldRequired');

    return (
      <>
        <div style={{ marginBottom: 12 }}>
          <label style={labelText}>{t('address.streetLabel')}</label>
          <PlacesAddressInput
            value={data.address1}
            country={data.country}
            enabled={!props.puck?.isEditing}
            borderColor={borderColor}
            onChange={onChange}
            onFill={(filled) => fillAddress(filled, forBilling)}
            inputProps={{
              name: 'address1',
              placeholder: t('address.streetPlaceholder'),
              required: true,
              style: requiredInput('address1'),
            }}
          />
          {a1HasPoBox && fieldError(poBoxMessage)}
          {errors.has('address1') && !a1HasPoBox && fieldError(requiredMessage)}
        </div>

        <div style={{ marginBottom: 12 }}>
          <label style={labelText}>{t('address.aptLabel')}</label>
          <input
            type="text"
            name="address2"
            value={data.address2}
            onChange={onChange}
            placeholder={t('address.aptPlaceholder')}
            style={highlightIf(a2HasPoBox)}
          />
          {a2HasPoBox && fieldError(poBoxMessage)}
        </div>

        <div className="autonnel-form-grid-2" style={{ marginBottom: 12 }}>
          <div>
            <label style={labelText}>{t('address.cityLabel')}</label>
            <input
              type="text"
              name="city"
              value={data.city}
              onChange={onChange}
              placeholder={t('address.cityPlaceholder')}
              required={requiredFields.includes('city')}
              style={requiredInput('city')}
            />
            {errors.has('city') && fieldError(requiredMessage)}
          </div>
          {regionRule(data.country).kind !== 'none' && (
            <div>
              <label style={labelText}>{t(regionLabelKey(data.country))}</label>
              {stateControl(data, onChange)}
              {errors.has('state') && fieldError(requiredMessage)}
            </div>
          )}
        </div>

        <div className="autonnel-form-grid-2">
          <div>
            <label style={labelText}>{t('address.zipLabel')}</label>
            <input
              type="text"
              name="postalCode"
              value={data.postalCode}
              onChange={onChange}
              onBlur={() => normalizePostal(forBilling)}
              placeholder={t('address.zipPlaceholder')}
              required={requiredFields.includes('postalCode')}
              style={requiredInput('postalCode')}
            />
            {errors.has('postalCode') && fieldError(requiredMessage)}
          </div>
          <div>
            <label style={labelText}>{t('address.countryLabel')}</label>
            <select
              name="country"
              value={data.country}
              onChange={onChange}
              required
              style={baseInput}
            >
              {countries.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </>
    );
  };

  const showBilling = type === 'both';

  return (
    <div
      style={{ background: backgroundColor, padding }}
      className="autonnel-address-form"
      data-form-type={type}
    >
      {sectionTitle && (
        <div
          style={{
            marginBottom: 12,
            paddingBottom: 8,
            borderBottom: '1px solid ' + borderColor,
          }}
        >
          <SectionTitle title={sectionTitle} marginBottom={0} />
        </div>
      )}

      {addressFields(shipping, (e) => editField(e, false), false)}

      {showBilling && (
        <div style={{ marginTop: 16 }}>
          <label
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              cursor: 'pointer',
              padding: '8px 0',
            }}
          >
            <input
              type="checkbox"
              checked={reuseShipping}
              onChange={(e) => setReuseShipping(e.target.checked)}
              style={{ width: 16, height: 16 }}
            />
            <span
              style={{
                fontSize: scaledFontSize(13),
                fontWeight: 500,
                color: INK,
              }}
            >
              {t('address.billingSameAsShipping')}
            </span>
          </label>
          {!reuseShipping && (
            <div
              style={{
                marginTop: 16,
                paddingTop: 16,
                borderTop: '1px solid ' + borderColor,
              }}
            >
              <span
                style={{
                  fontSize: scaledFontSize(15),
                  fontWeight: 700,
                  color: '#333',
                  textTransform: 'uppercase',
                  letterSpacing: '0.5px',
                }}
              >
                {t('address.billingAddress')}
              </span>
              {addressFields(billing, (e) => editField(e, true), true)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function regionLabelKey(country: string) {
  const rule = regionRule(country);
  return rule.kind === 'select' ? rule.labelKey : 'address.stateLabel';
}

type AddressHandler = (
  e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>,
) => void;

export const StandaloneShippingFormConfig = {
  label: 'Standalone Address Form',
  fields: {
    sectionTitle: createTextField({
      label: 'Section Title',
      defaultColor: '#333333',
      defaultFontSize: 15,
    }),
    type: {
      type: 'radio' as const,
      label: 'Address Type',
      options: [
        { label: 'Shipping Only', value: 'shipping' },
        { label: 'Billing Only', value: 'billing' },
        { label: 'Both (with toggle)', value: 'both' },
      ],
    },
    backgroundColor: createColorField({ label: 'Background Color' }),
    borderColor: createColorField({ label: 'Border Color' }),
    padding: { type: 'number' as const, label: 'Padding', min: 0, max: 64 },
    ...addressRequirementFields,
    allowedCountries: allowedCountriesField,
  },
  defaultProps: {
    sectionTitle: { text: 'Shipping Address', color: '#333333', fontSize: 15 },
    type: 'shipping',
    backgroundColor: '#ffffff',
    borderColor: '#cccccc',
    padding: 24,
    ...addressRequirementDefaults,
  },
  render: StandaloneShippingForm,
};

export default StandaloneShippingForm;
