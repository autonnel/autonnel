import { canonicalAdsPlatform, getAdsOAuthApp, getRelayBaseUrl, relayEnabledFor } from '@/lib/config/ads-apps';

export const ADS_OAUTH_RETURN_COOKIE = 'autonnel_ads_oauth_return';

export type AdsOAuthReturn = 'marketing';

export function parseAdsOAuthReturn(value: string | null | undefined): AdsOAuthReturn | null {
  return value === 'marketing' ? 'marketing' : null;
}

export function adsOAuthReturnPath(returnTo: AdsOAuthReturn | null): string {
  return returnTo === 'marketing' ? '/marketing' : '/settings/ads';
}

export function readAdsOAuthReturnCookie(request: Request): AdsOAuthReturn | null {
  const header = request.headers.get('cookie') ?? '';
  const match = header.match(new RegExp(`(?:^|;\\s*)${ADS_OAUTH_RETURN_COOKIE}=([^;]*)`));
  return parseAdsOAuthReturn(match?.[1]);
}

export function adsOAuthReturnCookie(returnTo: AdsOAuthReturn | null): string {
  const base = `${ADS_OAUTH_RETURN_COOKIE}=${returnTo ?? ''}; Path=/api/ads/oauth; HttpOnly; Secure; SameSite=Lax`;
  return returnTo ? `${base}; Max-Age=900` : `${base}; Max-Age=0`;
}

const ERROR_MESSAGES: Record<string, string> = {
  missing_code_or_state: 'The ad platform did not return an authorization code. Try again.',
  missing_state: 'The authorization response was incomplete. Try again.',
  invalid_state: 'The authorization link expired or was already used. Start the connection again.',
  relay_disabled: 'Hosted authorization is not available for this platform.',
  provider_error: 'The ad platform reported an authorization error. Try again.',
  missing_token: 'The ad platform did not return an access token. Try again.',
  invalid_token: 'The access token from the ad platform could not be read.',
  no_ad_accounts: 'Authorized, but no ad accounts were found for this login.',
  connection_failed: 'Authorized, but saving the connection failed. Try again.',
};

export function adsOAuthResultMessage(params: URLSearchParams): { tone: 'ok' | 'error'; text: string } | null {
  const error = params.get('error');
  if (error) return { tone: 'error', text: ERROR_MESSAGES[error] ?? 'Connecting the ad account failed.' };
  if (params.has('connected')) return { tone: 'ok', text: 'Ad account connected.' };
  return null;
}

export interface AdsOAuthOption {
  kind: 'relay' | 'own';
  label: string;
  href: string;
}

const OAUTH_PLATFORM_IDS = new Set(['FACEBOOK', 'TIKTOK']);

export function supportsAdsOAuth(platformId: string): boolean {
  return OAUTH_PLATFORM_IDS.has(platformId);
}

export async function adsOAuthOptions(platformId: string, returnTo: AdsOAuthReturn): Promise<AdsOAuthOption[]> {
  if (!supportsAdsOAuth(platformId)) return [];
  const slug = canonicalAdsPlatform(platformId).toLowerCase();
  const base = `/api/ads/oauth/${slug}/authorize`;
  const [relayBase, ownApp] = await Promise.all([
    relayEnabledFor(platformId) ? getRelayBaseUrl() : Promise.resolve(null),
    getAdsOAuthApp(platformId),
  ]);
  const options: AdsOAuthOption[] = [];
  if (relayBase) options.push({ kind: 'relay', label: 'Use our app', href: `${base}?mode=relay&return=${returnTo}` });
  if (ownApp) options.push({ kind: 'own', label: 'Use your own app', href: `${base}?return=${returnTo}` });
  return options;
}
