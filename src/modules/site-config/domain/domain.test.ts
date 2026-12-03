import { describe, it, expect } from 'vitest';
import { Domain, DomainSet, normalizeHost, normalizeDomainIdentity } from './domain';

describe('Domain', () => {
  it('normalizes host to lowercase and trims', () => {
    expect(normalizeHost('  Example.COM ')).toBe('example.com');
  });

  it('rejects invalid host format', () => {
    expect(() => normalizeHost('not a host')).toThrow(/Invalid domain/);
    expect(() => normalizeHost('localhost')).toThrow(/Invalid domain/);
  });

  it('creates a non-primary domain by default', () => {
    const d = Domain.create({ tenantId: 't1', host: 'shop.example.com' });
    expect(d.isPrimary).toBe(false);
    expect(d.host).toBe('shop.example.com');
  });
});

describe('normalizeDomainIdentity', () => {
  it('trims values, lowercases emails and maps blanks to null', () => {
    expect(normalizeDomainIdentity({ storeName: ' Rovina ', fromEmail: ' Hi@Rovina.COM ', fromName: '', replyTo: '  ', logoUrl: undefined })).toEqual({
      storeName: 'Rovina', logoUrl: null, faviconUrl: null, fromEmail: 'hi@rovina.com', fromName: null, replyTo: null, timeZone: null, noindex: null,
    });
  });

  it('rejects a malformed address and a non-https logo', () => {
    expect(() => normalizeDomainIdentity({ fromEmail: 'not-an-email' })).toThrow(/from email/);
    expect(() => normalizeDomainIdentity({ replyTo: 'a@b' })).toThrow(/reply-to/);
    expect(() => normalizeDomainIdentity({ logoUrl: 'http://cdn.example.com/l.png' })).toThrow(/https/);
    expect(() => normalizeDomainIdentity({ faviconUrl: 'http://cdn.example.com/f.png' })).toThrow(/Favicon URL/);
    expect(() => normalizeDomainIdentity({ timeZone: 'Mars/Olympus' })).toThrow(/time zone/);
    expect(normalizeDomainIdentity({ timeZone: ' Europe/Berlin ' }).timeZone).toBe('Europe/Berlin');
  });
});

describe('DomainSet invariant', () => {
  it('forces the first domain to be primary', () => {
    const set = new DomainSet([]);
    expect(set.resolveNewPrimary(false)).toBe(true);
  });

  it('honors the requested primary flag once a domain exists', () => {
    const existing = Domain.rehydrate({ id: '1', tenantId: 't1', host: 'a.com', isPrimary: true });
    const set = new DomainSet([existing]);
    expect(set.resolveNewPrimary(false)).toBe(false);
    expect(set.hasPrimary()).toBe(true);
    expect(set.primary()).toBe(existing);
  });
});
