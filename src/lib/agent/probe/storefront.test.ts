import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ secret: null as string | null, read: vi.fn() }));

vi.mock('./secret', () => ({ readProbeSecret: h.read }));

import { signProbe, PROBE_HEADER } from './signature';
import { customerPath, readStorefrontProbe } from './storefront';

const secret = 'c'.repeat(64);

function request(url: string, headers: Record<string, string> = {}): Request {
  return new Request(url, { headers });
}

beforeEach(() => {
  h.read.mockReset().mockImplementation(async () => h.secret);
  h.secret = secret;
});

describe('customerPath', () => {
  it('strips the internal storefront rewrite prefix', () => {
    expect(customerPath(new URL('https://shop.example/storefront/'))).toBe('/');
    expect(customerPath(new URL('https://shop.example/storefront/lp'))).toBe('/lp');
    expect(customerPath(new URL('https://shop.example/storefront/a/b'))).toBe('/a/b');
    expect(customerPath(new URL('https://shop.example/storefrontx'))).toBe('/storefrontx');
  });
});

describe('readStorefrontProbe', () => {
  it('returns the side for a header signed for this host and customer path', async () => {
    const header = await signProbe({ secret, host: 'shop.example', path: '/lp', side: 'blocked' });
    const req = request('https://shop.example/storefront/lp?x=1', { host: 'Shop.Example:8443', [PROBE_HEADER]: header });
    expect(await readStorefrontProbe(req, new URL(req.url))).toEqual({ side: 'blocked' });
  });

  it('is null without a header and does not touch the secret', async () => {
    const req = request('https://shop.example/storefront/lp');
    expect(await readStorefrontProbe(req, new URL(req.url))).toBeNull();
    expect(h.read).not.toHaveBeenCalled();
  });

  it('is null for a header replayed on another path or host', async () => {
    const header = await signProbe({ secret, host: 'shop.example', path: '/lp', side: 'visitor' });
    const other = request('https://shop.example/storefront/other', { [PROBE_HEADER]: header });
    expect(await readStorefrontProbe(other, new URL(other.url))).toBeNull();
    const host = request('https://evil.example/storefront/lp', { [PROBE_HEADER]: header });
    expect(await readStorefrontProbe(host, new URL(host.url))).toBeNull();
  });

  it('is null when no secret exists or reading it fails', async () => {
    const header = await signProbe({ secret, host: 'shop.example', path: '/lp', side: 'visitor' });
    const req = request('https://shop.example/storefront/lp', { [PROBE_HEADER]: header });
    h.secret = null;
    expect(await readStorefrontProbe(req, new URL(req.url))).toBeNull();
    h.read.mockRejectedValue(new Error('db down'));
    expect(await readStorefrontProbe(req, new URL(req.url))).toBeNull();
  });
});
