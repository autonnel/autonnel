import { ApiError } from '@/lib/api/define-route';
import { PaymentAccountInUseError, PaymentAccountNameTakenError, PaymentBindingError } from './accounts';
import { MASKED } from './account-dto';
import { detectPayPalEnvironment, PayPalCredentialsError } from './paypal-environment';

export function asStringMap(raw: unknown, label: string): Record<string, string> | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new ApiError(400, `${label} must be an object`);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== 'string') throw new ApiError(400, `${label}.${k} must be a string`);
    out[k] = v;
  }
  return out;
}

export function asSettings(raw: unknown): Record<string, unknown> | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new ApiError(400, 'settings must be an object');
  return raw as Record<string, unknown>;
}

export function requireName(raw: unknown): string {
  const name = typeof raw === 'string' ? raw.trim() : '';
  if (!name) throw new ApiError(400, 'name is required');
  return name;
}

export function asOptionalBoolean(raw: unknown, label: string): boolean | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'boolean') throw new ApiError(400, `${label} must be a boolean`);
  return raw;
}

function provided(v: string | undefined): string {
  return v && v !== MASKED ? v.trim() : '';
}

function paypalClientId(next: Record<string, string> | undefined, stored: Record<string, string> = {}): string {
  return provided(next?.clientId) || provided(next?.client_id) || stored.clientId || stored.client_id || '';
}

// The storefront renders the PayPal SDK with the bound account's clientId, so an account without one cannot work.
export function assertProviderCredentials(
  provider: string,
  next: Record<string, string> | undefined,
  stored: Record<string, string> = {},
): void {
  if (provider === 'PAYPAL' && !paypalClientId(next, stored)) {
    throw new ApiError(400, 'clientId is required for PayPal accounts');
  }
}

// Mode is never trusted from the form for PayPal: it is whichever environment accepts the credentials,
// so a sandbox app saved as live (or the reverse) fails here instead of at the buyer's checkout.
export async function withVerifiedPayPalMode(
  provider: string,
  next: { credentials?: Record<string, string>; settings?: Record<string, unknown> },
  stored: { credentials?: Record<string, string>; settings?: Record<string, unknown> } = {},
): Promise<Record<string, unknown> | undefined> {
  if (provider !== 'PAYPAL' || (next.credentials === undefined && next.settings === undefined)) return next.settings;
  const clientId = paypalClientId(next.credentials, stored.credentials);
  const clientSecret = provided(next.credentials?.clientSecret) || stored.credentials?.clientSecret || '';
  if (!clientId) throw new ApiError(400, 'clientId is required for PayPal accounts');
  if (!clientSecret) throw new ApiError(400, 'clientSecret is required for PayPal accounts');
  try {
    const mode = await detectPayPalEnvironment(clientId, clientSecret);
    return { ...(next.settings ?? stored.settings ?? {}), mode };
  } catch (err) {
    if (err instanceof PayPalCredentialsError) throw new ApiError(err.reason === 'invalid' ? 400 : 502, err.message);
    throw err;
  }
}

export function toAccountApiError(err: unknown): never {
  if (err instanceof PaymentAccountNameTakenError) throw new ApiError(409, 'an account with this name already exists');
  if (err instanceof PaymentAccountInUseError) {
    throw new ApiError(409, err.reason === 'bound' ? 'account is bound to a domain' : 'account is used by existing payments');
  }
  if (err instanceof PaymentBindingError && err.code === 'ACCOUNT_NOT_FOUND') throw new ApiError(404, 'Payment account not found');
  throw err;
}
