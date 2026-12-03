import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const keys = vi.hoisted(() => ({ apiKey: undefined as string | undefined, account: undefined as string | undefined }));
vi.mock('@/lib/config/keys', () => ({
  getGoogleMapsApiKey: async () => keys.apiKey,
  getGoogleMapsServiceAccount: async () => keys.account,
}));

import { whitelistDomainForMapsKey, parseServiceAccount, referrersForHost } from './referrer-whitelist';

describe('whitelistDomainForMapsKey', () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    keys.apiKey = undefined;
    keys.account = undefined;
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('does nothing when Maps is not configured', async () => {
    await expect(whitelistDomainForMapsKey('shop.example.com')).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('swallows failures when the service account is unusable', async () => {
    keys.apiKey = 'AIza-test';
    keys.account = JSON.stringify({ client_email: 'sa@p.iam.gserviceaccount.com', private_key: 'not-a-key' });
    await expect(whitelistDomainForMapsKey('shop.example.com')).resolves.toBeUndefined();
  });

  it('ignores invalid service account JSON', async () => {
    keys.apiKey = 'AIza-test';
    keys.account = 'nope';
    await expect(whitelistDomainForMapsKey('shop.example.com')).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('helpers', () => {
  it('parses service account JSON', () => {
    expect(parseServiceAccount('{"client_email":"a","private_key":"b"}')).toEqual({ client_email: 'a', private_key: 'b' });
    expect(parseServiceAccount('{"client_email":"a"}')).toBeNull();
  });
  it('formats the referrer', () => {
    expect(referrersForHost('shop.example.com')).toEqual(['https://shop.example.com/*', 'https://*.shop.example.com/*']);
  });
});
