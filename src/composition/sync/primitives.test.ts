import { describe, it, expect } from 'vitest';
import { decodeCursor, encodeCursor, InvalidSyncCursorError } from './cursor';
import { isoExponent, toIsoMinor } from './money';
import { adAttributionFromUrl, syncPlatform } from './attribution';
import { syncOrderStatus } from './order-status';

describe('sync cursor', () => {
  it('round-trips the key of its own stream', () => {
    const c = encodeCursor('orders', ['2026-11-18T00:00:00.000Z', 'o-1']);
    expect(decodeCursor('orders', c)).toEqual(['2026-11-18T00:00:00.000Z', 'o-1']);
  });

  it('is opaque and URL safe', () => {
    const c = encodeCursor('ad-spend', ['2026-11-18T00:00:00.000Z', 'META', 'act/1', 'ad+1', '2026-11-17']);
    expect(c).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(c).not.toContain('META');
  });

  it.each([
    ['garbage', 'not-a-cursor'],
    ['empty', ''],
    ['wrong stream', encodeCursor('ad-objects', ['2026-11-18T00:00:00.000Z', 'x', 'META', 'ad'])],
    ['wrong arity', encodeCursor('orders', ['2026-11-18T00:00:00.000Z'])],
    ['bad time', encodeCursor('orders', ['yesterday', 'o-1'])],
  ])('rejects %s', (_label, raw) => {
    expect(() => decodeCursor('orders', raw)).toThrow(InvalidSyncCursorError);
  });

  it('validates per-stream key parts', () => {
    expect(() => decodeCursor('ad-spend', encodeCursor('ad-spend', ['2026-11-18T00:00:00.000Z', 'META', 'a', 'ad', '18/11/2026']))).toThrow(InvalidSyncCursorError);
    expect(() => decodeCursor('ad-objects', encodeCursor('ad-objects', ['2026-11-18T00:00:00.000Z', 'x', 'META', 'creative']))).toThrow(InvalidSyncCursorError);
  });
});

describe('ISO minor units', () => {
  it('knows the ISO 4217 exponents', () => {
    expect(isoExponent('USD')).toBe(2);
    expect(isoExponent('JPY')).toBe(0);
    expect(isoExponent('KWD')).toBe(3);
    expect(isoExponent('CLF')).toBe(4);
    expect(isoExponent('sar')).toBe(2);
  });

  it('converts autonnel hundredths to the currency exponent', () => {
    expect(toIsoMinor(1000, 'USD')).toBe(1000);
    expect(toIsoMinor(100000, 'JPY')).toBe(1000);
    expect(toIsoMinor(1234, 'KWD')).toBe(12340);
    expect(toIsoMinor(150, 'JPY')).toBe(2);
  });
});

describe('ad attribution from the landing URL', () => {
  it('reads the ad ids the ad-link builder appends', () => {
    expect(adAttributionFromUrl('https://shop.test/lp?utm_source=facebook&campaign_id=c1&adset_id=as1&ad_id=ad1&fbclid=x')).toEqual({
      campaignId: 'c1', adsetId: 'as1', adId: 'ad1', platform: 'meta',
    });
  });

  it('infers the platform from the click id when utm_source is absent', () => {
    expect(adAttributionFromUrl('https://shop.test/?campaign_id=c9&ttclid=t')).toEqual({ campaignId: 'c9', platform: 'tiktok' });
  });

  it('drops unexpanded macros', () => {
    expect(adAttributionFromUrl('https://shop.test/?campaign_id={{campaign.id}}&ad_id=__CID__&adset_id=a2')).toEqual({ adsetId: 'a2' });
  });

  it('is null without any ad id or a usable URL', () => {
    expect(adAttributionFromUrl('https://shop.test/?utm_source=facebook&fbclid=x')).toBeNull();
    expect(adAttributionFromUrl('not a url')).toBeNull();
    expect(adAttributionFromUrl(undefined)).toBeNull();
  });

  it('normalizes stored platform aliases', () => {
    expect(syncPlatform('META')).toBe('meta');
    expect(syncPlatform('FACEBOOK')).toBe('meta');
    expect(syncPlatform('GOOGLE_ADS')).toBe('google');
    expect(syncPlatform('TIKTOK')).toBe('tiktok');
    expect(syncPlatform('BING_ADS')).toBe('bing');
  });
});

describe('order status mapping', () => {
  it.each([
    ['PENDING', 'PENDING'],
    ['PAID', 'PAID'],
    ['SHIPPED', 'PAID'],
    ['DELIVERED', 'PAID'],
    ['PARTIALLY_REFUNDED', 'PARTIALLY_REFUNDED'],
    ['REFUNDED', 'REFUNDED'],
    ['CANCELED', 'CANCELLED'],
    ['CANCELLED', 'CANCELLED'],
  ])('%s -> %s', (from, to) => {
    expect(syncOrderStatus(from)).toBe(to);
  });

  it('refuses an unknown status instead of guessing', () => {
    expect(() => syncOrderStatus('ON_HOLD')).toThrow();
  });
});
