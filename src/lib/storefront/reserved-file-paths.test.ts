import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/plugins/registry', () => ({
  getPublicPluginPrefixes: () => ['/go/aff/'],
  getPublicPluginPaths: () => ['/plugin-exact.json'],
}));

import { getReservedFilePaths, isReservedAtServeTime, setBuiltinAssetPaths } from './reserved-file-paths';

describe('getReservedFilePaths', () => {
  it('reserves system prefixes but frees robots.txt, sitemap and favicon', () => {
    const { prefixes } = getReservedFilePaths();
    expect(prefixes).toEqual(expect.arrayContaining(['/api/', '/_astro/', '/n/', '/storefront/', '/go/aff/']));
    expect(prefixes).not.toContain('/robots.txt');
    expect(prefixes).not.toContain('/sitemap');
    expect(prefixes).not.toContain('/favicon');
  });

  it('includes plugin exact paths and built-in assets', () => {
    setBuiltinAssetPaths(['/favicon.svg']);
    const reserved = getReservedFilePaths();
    expect(reserved.paths).toContain('/plugin-exact.json');
    expect(reserved.builtin.has('/favicon.svg')).toBe(true);
  });
});

describe('isReservedAtServeTime', () => {
  it('checks prefixes and plugin paths only', () => {
    setBuiltinAssetPaths(['/favicon.svg']);
    expect(isReservedAtServeTime('/go/aff/x.html')).toBe(true);
    expect(isReservedAtServeTime('/plugin-exact.json')).toBe(true);
    expect(isReservedAtServeTime('/favicon.svg')).toBe(false);
    expect(isReservedAtServeTime('/sitemap.xml')).toBe(false);
  });
});
