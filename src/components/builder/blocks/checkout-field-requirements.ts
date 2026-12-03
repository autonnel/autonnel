import { useEffect, useId } from 'react';
import { registerRequiredFields, type CheckoutField } from '@/scripts/checkout-fields';

export interface AddressRequirementProps {
  requireCity?: boolean;
  requireState?: boolean;
  requirePostalCode?: boolean;
}

export const requiredToggle = (label: string) => ({
  type: 'radio' as const,
  label,
  options: [
    { label: 'Required', value: true },
    { label: 'Optional', value: false },
  ],
});

export const addressRequirementFields = {
  requireCity: requiredToggle('City'),
  requireState: requiredToggle('State / Province'),
  requirePostalCode: requiredToggle('Postal Code'),
};

export const allowedCountriesField = {
  type: 'text' as const,
  label: 'Allowed Countries (ISO codes, e.g. "PL, RO"; empty = all)',
};

export const addressRequirementDefaults = {
  requireCity: true,
  requireState: false,
  requirePostalCode: true,
};

export function addressRequiredFields({
  requireCity = true,
  requireState = false,
  requirePostalCode = true,
}: AddressRequirementProps): CheckoutField[] {
  return [
    'address1',
    ...(requireCity ? (['city'] as const) : []),
    ...(requireState ? (['state'] as const) : []),
    ...(requirePostalCode ? (['postalCode'] as const) : []),
  ];
}

// Payment buttons validate against the union of what every mounted checkout form declares.
export function useRequiredCheckoutFields(fields: CheckoutField[]): void {
  const owner = useId();
  const signature = fields.join(',');
  useEffect(() => registerRequiredFields(owner, signature ? (signature.split(',') as CheckoutField[]) : []), [owner, signature]);
}
