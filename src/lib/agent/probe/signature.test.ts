import { describe, expect, it } from 'vitest';
import { PROBE_HEADER, PROBE_MAX_SKEW_S, signProbe, verifyProbe } from './signature';

const secret = 'a'.repeat(64);
const now = new Date('2026-12-02T10:00:00Z');
const base = { secret, host: 'shop.example', path: '/lp', now };

describe('probe signature', () => {
  it('exposes the header name and skew', () => {
    expect(PROBE_HEADER).toBe('x-autonnel-probe');
    expect(PROBE_MAX_SKEW_S).toBe(300);
  });

  it('has the documented shape', async () => {
    const header = await signProbe({ ...base, side: 'blocked' });
    expect(header).toMatch(/^1796205600\.blocked\.[0-9a-f]{64}$/);
  });

  it('round trips both sides', async () => {
    for (const side of ['visitor', 'blocked'] as const) {
      const header = await signProbe({ ...base, side });
      expect(await verifyProbe({ header, secret, host: 'shop.example', path: '/lp', now })).toEqual({ side });
    }
  });

  it('normalizes host case and port', async () => {
    const header = await signProbe({ ...base, host: 'Shop.Example:443', side: 'visitor' });
    expect(await verifyProbe({ header, secret, host: 'shop.example', path: '/lp', now })).toEqual({ side: 'visitor' });
  });

  it('accepts a timestamp up to 300 seconds off either way', async () => {
    const header = await signProbe({ ...base, side: 'visitor' });
    for (const offset of [300, -300]) {
      const at = new Date(now.getTime() + offset * 1000);
      expect(await verifyProbe({ header, secret, host: 'shop.example', path: '/lp', now: at })).toEqual({ side: 'visitor' });
    }
  });

  it('rejects a replay on another path or host, a stale or future timestamp, a swapped side and tampering', async () => {
    const header = await signProbe({ ...base, side: 'visitor' });
    const verify = (h: string | null, over: Partial<{ host: string; path: string; now: Date; secret: string | null }> = {}) =>
      verifyProbe({ header: h, secret, host: 'shop.example', path: '/lp', now, ...over });

    expect(await verify(header, { path: '/other' })).toBeNull();
    expect(await verify(header, { host: 'other.example' })).toBeNull();
    expect(await verify(header, { now: new Date(now.getTime() + 301_000) })).toBeNull();
    expect(await verify(header, { now: new Date(now.getTime() - 301_000) })).toBeNull();
    expect(await verify(header.replace('.visitor.', '.blocked.'))).toBeNull();
    const hex = header.split('.')[2];
    const flipped = `${hex.slice(0, -1)}${hex.endsWith('0') ? '1' : '0'}`;
    expect(await verify(header.replace(hex, flipped))).toBeNull();
    expect(await verify(header.replace(hex, hex.slice(2)))).toBeNull();
    expect(await verify(header, { secret: 'b'.repeat(64) })).toBeNull();
  });

  it('treats missing or malformed input as no probe', async () => {
    const verify = (header: string | null, s: string | null = secret) => verifyProbe({ header, secret: s, host: 'shop.example', path: '/lp', now });
    expect(await verify(null)).toBeNull();
    expect(await verify('')).toBeNull();
    expect(await verify('garbage')).toBeNull();
    expect(await verify('1796205600.other.00')).toBeNull();
    expect(await verify('abc.visitor.00')).toBeNull();
    expect(await verify(await signProbe({ ...base, side: 'visitor' }), null)).toBeNull();
  });
});
