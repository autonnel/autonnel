export interface AddressData {
  email: string;
  firstName: string;
  lastName: string;
  phone: string;
  addressSearch: string;
  address1: string;
  address2: string;
  city: string;
  state: string;
  postalCode: string;
  country: string;
}

export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const PO_BOX_REGEX =
  /(?:^|\s|,)(?:p\.?\s*o\.?\s*box|p\.?\s*o\.?\s*b\.?(?:\s|$|[0-9#])|post\s+office\s+box)/i;

export function emptyAddressData(country = 'US'): AddressData {
  return {
    email: '',
    firstName: '',
    lastName: '',
    phone: '',
    addressSearch: '',
    address1: '',
    address2: '',
    city: '',
    state: '',
    postalCode: '',
    country,
  };
}

export function isAddressComplete(data: AddressData): boolean {
  return Boolean(
    data.email &&
      data.firstName &&
      data.lastName &&
      data.address1 &&
      data.city &&
      data.state &&
      data.postalCode &&
      data.country,
  );
}

export const isBrowser = typeof window !== 'undefined';
