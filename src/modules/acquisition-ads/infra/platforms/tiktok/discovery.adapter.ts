import type { AdAccountDiscoveryPort, DiscoveredAdAccount } from '../../../application/ports/outbound';
import { createLogger } from '@/lib/logger';
import { tiktokCapability } from './capability';

type FetchLike = typeof fetch;

const BASE = `https://business-api.tiktok.com/open_api/${tiktokCapability.apiVersion}`;
const DEFAULT_MAX_ACCOUNTS = 200;
const logger = createLogger('TikTokAccountDiscovery');

export interface TikTokAppCredentials {
  clientId: string;
  clientSecret: string;
}

export class TikTokAccountDiscoveryAdapter implements AdAccountDiscoveryPort {
  readonly platform = 'TIKTOK';

  constructor(
    // Only available in the bring-your-own-app flow. The hosted relay keeps its app credentials,
    // so relay grants are discovered from the advertiser_ids returned with the token instead.
    private readonly app: TikTokAppCredentials | undefined,
    // Arrow, not a bare `fetch` reference: called as `this.fetchImpl(...)` a bare reference
    // rebinds `this` and Workers throws "Illegal invocation".
    private readonly fetchImpl: FetchLike = (input, init) => fetch(input, init),
    private readonly maxAccounts: number = DEFAULT_MAX_ACCOUNTS,
  ) {}

  async listAccounts(input: { accessToken: string; accountIds?: string[] }): Promise<DiscoveredAdAccount[]> {
    if (!this.app) {
      if (input.accountIds?.length) return this.describeAccounts(input.accessToken, input.accountIds);
      throw new Error('TIKTOK account discovery requires the app id and secret, or the advertiser ids from the grant');
    }

    const q = new URLSearchParams({ app_id: this.app.clientId, secret: this.app.clientSecret });
    const res = await this.fetchImpl(`${BASE}/oauth2/advertiser/get/?${q.toString()}`, {
      headers: { 'Access-Token': input.accessToken },
    });
    if (!res.ok) throw new Error(`TIKTOK advertiser/get ${res.status}`);
    const json = (await res.json()) as { code?: number; message?: string; data?: { list?: any[] } };
    // TikTok answers HTTP 200 with a non-zero envelope code on failure; trusting the HTTP status
    // alone would silently discover zero accounts instead of surfacing the real error.
    if (json.code !== 0) throw new Error(`TIKTOK advertiser/get ${json.code}: ${json.message ?? 'unknown'}`);

    const list = json.data?.list ?? [];
    const truncated = list.length > this.maxAccounts;
    const bounded = truncated ? list.slice(0, this.maxAccounts) : list;
    if (truncated) {
      logger.warn('TIKTOK advertiser/get returned more accounts than the discovery cap; extra accounts were dropped', {
        total: list.length,
        cap: this.maxAccounts,
      });
    }

    const accounts: DiscoveredAdAccount[] = [];
    for (const a of bounded) {
      if (!a.advertiser_id) continue;
      // advertiser/get carries no currency or timezone; TikTokInsightsAdapter already resolves
      // both lazily from /advertiser/info/ on first sync and persists them, so leaving these null
      // here is the documented gap, not a missed field.
      accounts.push({
        externalAccountId: String(a.advertiser_id),
        name: a.advertiser_name ? String(a.advertiser_name) : null,
        currency: null,
        timezone: null,
      });
    }
    return accounts;
  }

  // /advertiser/info/ needs only the token and accepts up to 100 ids per call.
  private async describeAccounts(accessToken: string, ids: string[]): Promise<DiscoveredAdAccount[]> {
    const bounded = ids.slice(0, this.maxAccounts);
    if (ids.length > bounded.length) {
      logger.warn('TIKTOK grant carried more advertiser ids than the discovery cap; extra accounts were dropped', {
        total: ids.length,
        cap: this.maxAccounts,
      });
    }
    const accounts: DiscoveredAdAccount[] = [];
    for (let i = 0; i < bounded.length; i += 100) {
      const q = new URLSearchParams({ advertiser_ids: JSON.stringify(bounded.slice(i, i + 100)) });
      const res = await this.fetchImpl(`${BASE}/advertiser/info/?${q.toString()}`, {
        headers: { 'Access-Token': accessToken },
      });
      if (!res.ok) throw new Error(`TIKTOK advertiser/info ${res.status}`);
      const json = (await res.json()) as { code?: number; message?: string; data?: { list?: any[] } };
      if (json.code !== 0) throw new Error(`TIKTOK advertiser/info ${json.code}: ${json.message ?? 'unknown'}`);
      for (const a of json.data?.list ?? []) {
        if (!a.advertiser_id) continue;
        accounts.push({
          externalAccountId: String(a.advertiser_id),
          name: a.name ? String(a.name) : null,
          currency: a.currency ? String(a.currency) : null,
          timezone: a.timezone ? String(a.timezone) : null,
        });
      }
    }
    return accounts;
  }
}
