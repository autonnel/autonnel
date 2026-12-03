import { describe, it, expect } from 'vitest';
import {
  DomainFileError,
  inferContentType,
  isFileShapedPath,
  isTextContentType,
  validateFilePath,
  type ReservedPaths,
} from './domain-file';

const reserved: ReservedPaths = {
  prefixes: ['/api/', '/_astro/', '/n/', '/storefront/', '/go/aff/'],
  paths: ['/plugin-exact.json'],
  builtin: new Set(['/favicon.svg']),
};

function rejects(path: string) {
  try {
    validateFilePath(path, reserved);
  } catch (err) {
    expect(err).toBeInstanceOf(DomainFileError);
    expect((err as DomainFileError).status).toBe(400);
    return;
  }
  throw new Error(`expected ${path} to be rejected`);
}

describe('validateFilePath', () => {
  it.each([
    '/sitemap.xml',
    '/robots.txt',
    '/favicon.ico',
    '/ads.txt',
    '/google1a2b.html',
    '/.well-known/apple-developer-merchantid-domain-association',
    '/a/b/c.json',
  ])('accepts %s', (path) => {
    expect(validateFilePath(path, reserved)).toBe(path);
  });

  it.each([
    'sitemap.xml',
    '/',
    '/x/',
    '//a.txt',
    '/a/../b.txt',
    '/./a.txt',
    '/a b.txt',
    '/a?b.txt',
    '/landing',
    `/${'a'.repeat(251)}.txt`,
    '/api/x.json',
    '/_astro/x.js',
    '/n/x.html',
    '/storefront/x.html',
    '/favicon.svg',
    '/go/aff/x.html',
    '/plugin-exact.json',
  ])('rejects %s', (path) => rejects(path));

  it('explains a built-in collision', () => {
    expect(() => validateFilePath('/favicon.svg', reserved)).toThrow(/built-in file/);
  });
});

describe('isFileShapedPath', () => {
  it('detects extensions and .well-known', () => {
    expect(isFileShapedPath('/a.xml')).toBe(true);
    expect(isFileShapedPath('/.well-known/x')).toBe(true);
    expect(isFileShapedPath('/')).toBe(false);
    expect(isFileShapedPath('/landing')).toBe(false);
    expect(isFileShapedPath('/a/b')).toBe(false);
  });
});

describe('inferContentType', () => {
  it.each([
    ['/s.xml', 'application/xml; charset=utf-8'],
    ['/a.txt', 'text/plain; charset=utf-8'],
    ['/x.png', 'image/png'],
    ['/x.ico', 'image/x-icon'],
    ['/.well-known/apple-developer-merchantid-domain-association', 'text/plain; charset=utf-8'],
    ['/.well-known/other', 'application/octet-stream'],
    ['/x.unknownext', 'application/octet-stream'],
  ])('%s -> %s', (path, type) => {
    expect(inferContentType(path)).toBe(type);
  });
});

describe('isTextContentType', () => {
  it.each([
    'text/plain; charset=utf-8',
    'application/xml',
    'application/json',
    'application/javascript',
    'image/svg+xml',
    'application/manifest+json',
  ])('%s is text', (t) => expect(isTextContentType(t)).toBe(true));

  it.each(['image/png', 'application/octet-stream'])('%s is binary', (t) => expect(isTextContentType(t)).toBe(false));
});
