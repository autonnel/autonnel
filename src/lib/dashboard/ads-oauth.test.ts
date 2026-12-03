// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { adsOAuthResultMessage, adsOAuthReturnPath, parseAdsOAuthReturn, readAdsOAuthReturnCookie } from './ads-oauth';

describe('ads oauth return target', () => {
  it('only accepts the marketing target', () => {
    expect(parseAdsOAuthReturn('marketing')).toBe('marketing');
    expect(parseAdsOAuthReturn('//evil.example')).toBeNull();
    expect(parseAdsOAuthReturn(null)).toBeNull();
    expect(adsOAuthReturnPath('marketing')).toBe('/marketing');
    expect(adsOAuthReturnPath(null)).toBe('/settings/ads');
  });

  it('reads the return cookie among others', () => {
    const req = (cookie: string) => new Request('https://x.test', { headers: { cookie } });
    expect(readAdsOAuthReturnCookie(req('a=1; autonnel_ads_oauth_return=marketing; b=2'))).toBe('marketing');
    expect(readAdsOAuthReturnCookie(req('xautonnel_ads_oauth_return=marketing'))).toBeNull();
    expect(readAdsOAuthReturnCookie(new Request('https://x.test'))).toBeNull();
  });
});

describe('adsOAuthResultMessage', () => {
  it('maps known error codes and success, and nothing otherwise', () => {
    expect(adsOAuthResultMessage(new URLSearchParams('connected=META'))).toEqual({ tone: 'ok', text: 'Ad account connected.' });
    expect(adsOAuthResultMessage(new URLSearchParams('error=no_ad_accounts'))?.text).toContain('no ad accounts');
    expect(adsOAuthResultMessage(new URLSearchParams('error=<script>'))).toEqual({ tone: 'error', text: 'Connecting the ad account failed.' });
    expect(adsOAuthResultMessage(new URLSearchParams('tab=platforms'))).toBeNull();
  });
});
