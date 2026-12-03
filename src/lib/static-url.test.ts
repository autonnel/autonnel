import { describe, it, expect } from 'vitest';
import { getRootDomain, getSiteStaticUrl, staticSubdomainError } from './static-url';

describe('getRootDomain', () => {
  it.each([
    ['example.com', 'example.com'],
    ['shop.example.com', 'example.com'],
    ['shop.example.co.uk', 'example.co.uk'],
    ['a.b.example.com.au', 'example.com.au'],
    ['x.lxian981.workers.dev', ''],
    ['foo.pages.dev', ''],
    ['127.0.0.1', ''],
    ['::1', ''],
    ['localhost', ''],
    ['intranet', ''],
    ['box.internal', ''],
  ])('%s -> %j', (host, root) => {
    expect(getRootDomain(host)).toBe(root);
  });
});

describe('getSiteStaticUrl', () => {
  it('defaults to static.<registrable domain>', () => {
    expect(getSiteStaticUrl(null, 'example.com')).toBe('https://static.example.com');
    expect(getSiteStaticUrl(null, 'shop.example.com')).toBe('https://static.example.com');
    expect(getSiteStaticUrl('', 'shop.example.co.uk')).toBe('https://static.example.co.uk');
  });

  it('falls back to relative URLs when the root cannot be ours', () => {
    expect(getSiteStaticUrl(null, 'x.lxian981.workers.dev')).toBe('');
    expect(getSiteStaticUrl(null, '127.0.0.1')).toBe('');
    expect(getSiteStaticUrl(null, 'localhost')).toBe('');
    expect(getSiteStaticUrl(null, null)).toBe('');
  });

  it('applies the same rule to a bare label', () => {
    expect(getSiteStaticUrl('cdn', 'shop.example.co.uk')).toBe('https://cdn.example.co.uk');
    expect(getSiteStaticUrl('cdn', 'x.lxian981.workers.dev')).toBe('');
    expect(getSiteStaticUrl('cdn', null)).toBe('');
  });

  it('keeps full hosts and URLs as given', () => {
    expect(getSiteStaticUrl('cdn.other.net', 'x.lxian981.workers.dev')).toBe('https://cdn.other.net');
    expect(getSiteStaticUrl('https://cdn.other.net/', '127.0.0.1')).toBe('https://cdn.other.net');
  });
});

describe('staticSubdomainError', () => {
  it.each(['static', 'cdn-1', 'static.example.com', 'https://cdn.example.com', 'https://cdn.example.com/assets/'])(
    'accepts %s',
    (v) => expect(staticSubdomainError(v)).toBeNull(),
  );

  it.each([
    ['http://cdn.example.com', /https/],
    ['static example', /DNS label/],
    ['static/assets', /DNS label/],
    ['cdn.example.com/assets', /DNS label/],
    ['-bad', /DNS label/],
    ['a..b', /DNS label/],
    ['https://cdn.example.com?x=1', /no credentials/],
    ['https://user:pw@cdn.example.com', /no credentials/],
    ['https://localhost', /no credentials/],
    ['ftp://cdn.example.com', /DNS label/],
  ])('rejects %s', (v, msg) => expect(staticSubdomainError(v)).toMatch(msg));
});

describe('buildStaticUrl', () => {
  it('joins the key to the resolved base or returns a relative path', async () => {
    const { buildStaticUrl } = await import('@/lib/s3');
    expect(buildStaticUrl('a/b.png', 'https://static.example.com')).toBe('https://static.example.com/a/b.png');
    expect(buildStaticUrl('a/b.png', '')).toBe('/a/b.png');
  });
});
