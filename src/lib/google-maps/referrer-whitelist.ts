import { createLogger } from '@/lib/logger';
import { getGoogleMapsApiKey, getGoogleMapsServiceAccount } from '@/lib/config/keys';

const logger = createLogger('GoogleMapsReferrerWhitelist');

const SCOPE = 'https://www.googleapis.com/auth/cloud-platform';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const KEYS_API = 'https://apikeys.googleapis.com/v2';

export interface ServiceAccount {
  client_email: string;
  private_key: string;
}

export function parseServiceAccount(raw: string): ServiceAccount | null {
  try {
    const parsed = JSON.parse(raw) as Partial<ServiceAccount>;
    if (typeof parsed.client_email === 'string' && typeof parsed.private_key === 'string') {
      return { client_email: parsed.client_email, private_key: parsed.private_key };
    }
  } catch {
    // not JSON
  }
  return null;
}

function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function pemToDer(pem: string): ArrayBuffer {
  const body = pem.replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, '');
  const bin = atob(body);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

async function fetchAccessToken(account: ServiceAccount): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const encode = (v: unknown) => b64url(new TextEncoder().encode(JSON.stringify(v)));
  const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({
    iss: account.client_email,
    scope: SCOPE,
    aud: TOKEN_URL,
    iat: now,
    exp: now + 3600,
  })}`;
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToDer(account.private_key),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned));
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${unsigned}.${b64url(new Uint8Array(signature))}`,
    }),
  });
  if (!res.ok) throw new Error(`token request failed: ${res.status}`);
  const json = (await res.json()) as { access_token?: string };
  if (!json.access_token) throw new Error('token response has no access_token');
  return json.access_token;
}

async function keysApi<T>(token: string, path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${KEYS_API}/${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
  });
  if (!res.ok) throw new Error(`apikeys ${init?.method ?? 'GET'} ${path.split('?')[0]} failed: ${res.status}`);
  return (await res.json()) as T;
}

export function referrersForHost(host: string): string[] {
  return [`https://${host}/*`, `https://*.${host}/*`];
}

// Adds the domain to the Maps key's HTTP referrer allowlist. Never throws: the domain is already
// created, and the Maps key is optional.
export async function whitelistDomainForMapsKey(host: string): Promise<void> {
  try {
    const [apiKey, rawAccount] = await Promise.all([getGoogleMapsApiKey(), getGoogleMapsServiceAccount()]);
    if (!apiKey || !rawAccount) return;
    const account = parseServiceAccount(rawAccount);
    if (!account) {
      logger.warn('Google Maps service account is not valid JSON', { host });
      return;
    }
    const token = await fetchAccessToken(account);
    const { name } = await keysApi<{ name: string }>(token, `keys:lookupKey?keyString=${encodeURIComponent(apiKey)}`);
    const key = await keysApi<{ restrictions?: { browserKeyRestrictions?: { allowedReferrers?: string[] } } }>(token, name);
    const current = key.restrictions?.browserKeyRestrictions;
    if (!current) return;
    const existing = current.allowedReferrers ?? [];
    const missing = referrersForHost(host).filter((r) => !existing.includes(r));
    if (missing.length === 0) return;
    await keysApi(token, `${name}?updateMask=restrictions.browserKeyRestrictions`, {
      method: 'PATCH',
      body: JSON.stringify({ restrictions: { browserKeyRestrictions: { allowedReferrers: [...existing, ...missing] } } }),
    });
  } catch (err) {
    logger.warn('Failed to whitelist domain for Google Maps key', { host, error: (err as Error).message });
  }
}
