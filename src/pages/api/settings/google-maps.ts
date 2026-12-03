import { withConfigAuditGroup } from '@/lib/config/config-audit';
import { defineRoute, ApiError } from '@/lib/api/define-route';
import { setConfig, deleteConfig } from '@/lib/config/get-config';
import { getGoogleMapsApiKey, getGoogleMapsServiceAccount, ConfigKeys } from '@/lib/config/keys';
import { parseServiceAccount } from '@/lib/google-maps/referrer-whitelist';
import type { GoogleMapsWire } from '@/contracts/settings';

function maskApiKey(key: string | undefined): string {
  if (!key) return '';
  if (key.length <= 4) return '••••';
  return `••••${key.slice(-4)}`;
}

async function read(): Promise<GoogleMapsWire> {
  const [apiKey, rawAccount] = await Promise.all([getGoogleMapsApiKey(), getGoogleMapsServiceAccount()]);
  const account = rawAccount ? parseServiceAccount(rawAccount) : null;
  return { apiKeyMasked: maskApiKey(apiKey), hasConfig: Boolean(apiKey), serviceAccountEmail: account?.client_email ?? '' };
}

export const GET = defineRoute('GET /api/settings/google-maps', { feature: 'SETTINGS_GOOGLE_MAPS' }, async () => read());

export const PUT = defineRoute('PUT /api/settings/google-maps', { feature: 'SETTINGS_GOOGLE_MAPS' }, async ({ input }) => withConfigAuditGroup('Google Maps', async () => {
  if (input && 'apiKey' in input) {
    const v = input.apiKey;
    if (v === null || v === '') {
      await deleteConfig(ConfigKeys.GOOGLE_MAPS_API_KEY.key);
    } else if (typeof v === 'string') {
      await setConfig(ConfigKeys.GOOGLE_MAPS_API_KEY.key, v.trim());
    } else {
      throw new ApiError(400, 'apiKey must be string or null');
    }
  }
  if (input && 'serviceAccount' in input) {
    const v = input.serviceAccount;
    if (v === null || v === '') {
      await deleteConfig(ConfigKeys.GOOGLE_MAPS_SERVICE_ACCOUNT.key);
    } else if (typeof v === 'string') {
      if (!parseServiceAccount(v)) throw new ApiError(400, 'serviceAccount must be a service account JSON key');
      await setConfig(ConfigKeys.GOOGLE_MAPS_SERVICE_ACCOUNT.key, v.trim());
    } else {
      throw new ApiError(400, 'serviceAccount must be string or null');
    }
  }
  return read();
}));
