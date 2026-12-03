import { describe, it, expect } from 'vitest';
import { buildAdLink } from './ad-link';

describe('buildAdLink', () => {
  it('appends Meta macros verbatim, without encoding the braces', () => {
    expect(buildAdLink('https://shop.example.com/lp', 'meta')).toBe(
      'https://shop.example.com/lp?utm_source=facebook&utm_campaign={{campaign.id}}&campaign_id={{campaign.id}}&adset_id={{adset.id}}&ad_id={{ad.id}}',
    );
  });

  it('uses TikTok macro names as TikTok defines them', () => {
    expect(buildAdLink('https://shop.example.com/lp', 'tiktok')).toBe(
      'https://shop.example.com/lp?utm_source=tiktok&utm_campaign=__CAMPAIGN_ID__&campaign_id=__CAMPAIGN_ID__&adset_id=__AID__&ad_id=__CID__',
    );
  });

  it('uses Google ValueTrack parameters', () => {
    expect(buildAdLink('https://shop.example.com/lp', 'google')).toBe(
      'https://shop.example.com/lp?utm_source=google&utm_campaign={campaignid}&campaign_id={campaignid}&adset_id={adgroupid}&ad_id={creative}',
    );
  });

  it('keeps an existing query string and hash', () => {
    expect(buildAdLink('https://shop.example.com/lp?variant=2#top', 'google')).toBe(
      'https://shop.example.com/lp?variant=2&utm_source=google&utm_campaign={campaignid}&campaign_id={campaignid}&adset_id={adgroupid}&ad_id={creative}#top',
    );
  });

  it('never overrides a param already on the URL', () => {
    expect(buildAdLink('https://shop.example.com/lp?utm_source=fb&utm_campaign=spring', 'meta')).toBe(
      'https://shop.example.com/lp?utm_source=fb&utm_campaign=spring&campaign_id={{campaign.id}}&adset_id={{adset.id}}&ad_id={{ad.id}}',
    );
  });

  it('does not double the separator after a trailing ?', () => {
    expect(buildAdLink('https://shop.example.com/lp?', 'tiktok')).toBe(
      'https://shop.example.com/lp?utm_source=tiktok&utm_campaign=__CAMPAIGN_ID__&campaign_id=__CAMPAIGN_ID__&adset_id=__AID__&ad_id=__CID__',
    );
  });
});
