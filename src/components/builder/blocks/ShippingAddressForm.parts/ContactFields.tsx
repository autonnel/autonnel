import React from 'react';
import { useTranslation } from '../../LanguageContext';
import type { AddressData } from './data';
import { PhoneField } from './PhoneField';

type Translate = ReturnType<typeof useTranslation>;

export function ContactFields({
  showEmail,
  showPhone,
  requireName,
  requirePhone,
  nameField = 'split',
  formData,
  labelStyle,
  errorMsgStyle,
  getFieldStyle,
  formatErrors,
  validationErrors,
  updateField,
  setFormData,
  validateEmail,
  detectPhoneCountry = true,
  t,
}: {
  showEmail: boolean;
  showPhone: boolean;
  requireName: boolean;
  requirePhone: boolean;
  nameField?: 'split' | 'full';
  formData: AddressData;
  labelStyle: React.CSSProperties;
  errorMsgStyle: React.CSSProperties;
  getFieldStyle: (name: string) => React.CSSProperties;
  formatErrors: Set<string>;
  validationErrors: Set<string>;
  updateField: (
    setData: React.Dispatch<React.SetStateAction<AddressData>>,
    name: keyof AddressData,
    value: string,
  ) => void;
  setFormData: React.Dispatch<React.SetStateAction<AddressData>>;
  validateEmail: (value: string) => void;
  detectPhoneCountry?: boolean;
  t: Translate;
}) {
  return (
    <>
      {showEmail && (
        <div style={{ marginBottom: 16 }}>
          <label style={labelStyle}>{t('address.emailLabel')}</label>
          <input
            type="email"
            name="email"
            placeholder={t('address.emailPlaceholder')}
            required
            value={formData.email}
            onChange={(e) => updateField(setFormData, 'email', e.target.value)}
            onBlur={(e) => validateEmail(e.target.value)}
            style={getFieldStyle('email')}
          />
          {(formatErrors.has('email') || validationErrors.has('email')) && (
            <p style={errorMsgStyle}>
              {formatErrors.has('email')
                ? t('validation.invalidEmailInline')
                : t('validation.fieldRequired')}
            </p>
          )}
        </div>
      )}

      {nameField === 'full' ? (
        <div style={{ marginBottom: 16 }}>
          <label style={labelStyle}>{t('address.fullNameLabel')}</label>
          {/* One field for the whole name: the order uses firstName + lastName joined, so the full
              name travels as firstName with no lastName input on the page. */}
          <input
            type="text"
            name="firstName"
            autoComplete="name"
            placeholder={t('address.fullNamePlaceholder')}
            required={requireName}
            value={formData.firstName}
            onChange={(e) => updateField(setFormData, 'firstName', e.target.value)}
            style={getFieldStyle('firstName')}
          />
          {validationErrors.has('firstName') && (
            <p style={errorMsgStyle}>{t('validation.fieldRequired')}</p>
          )}
        </div>
      ) : (
        <div className="autonnel-form-grid-2" style={{ marginBottom: 16 }}>
          <div>
            <label style={labelStyle}>{t('address.firstNameLabel')}</label>
            <input
              type="text"
              name="firstName"
              placeholder={t('address.firstNamePlaceholder')}
              required={requireName}
              value={formData.firstName}
              onChange={(e) => updateField(setFormData, 'firstName', e.target.value)}
              style={getFieldStyle('firstName')}
            />
            {validationErrors.has('firstName') && (
              <p style={errorMsgStyle}>{t('validation.fieldRequired')}</p>
            )}
          </div>
          <div>
            <label style={labelStyle}>{t('address.lastNameLabel')}</label>
            <input
              type="text"
              name="lastName"
              placeholder={t('address.lastNamePlaceholder')}
              required={requireName}
              value={formData.lastName}
              onChange={(e) => updateField(setFormData, 'lastName', e.target.value)}
              style={getFieldStyle('lastName')}
            />
            {validationErrors.has('lastName') && (
              <p style={errorMsgStyle}>{t('validation.fieldRequired')}</p>
            )}
          </div>
        </div>
      )}

      {showPhone && (
        <div style={{ marginBottom: 16 }}>
          <label style={labelStyle}>{t('address.phoneLabel')}</label>
          <PhoneField
            value={formData.phone}
            onChange={(value) => updateField(setFormData, 'phone', value)}
            fallbackCountry={formData.country}
            required={requirePhone}
            placeholder={t('address.phonePlaceholder')}
            fieldStyle={getFieldStyle('phone')}
            detectCountry={detectPhoneCountry}
          />
          {validationErrors.has('phone') && (
            <p style={errorMsgStyle}>{t('validation.fieldRequired')}</p>
          )}
        </div>
      )}
    </>
  );
}
