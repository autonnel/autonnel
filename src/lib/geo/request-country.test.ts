import { describe, it, expect } from 'vitest';
import { requestCountry } from './request-country';

function req(header?: string, ray = true): Request {
  const headers: Record<string, string> = {};
  if (header !== undefined) headers['cf-ipcountry'] = header;
  if (ray) headers['cf-ray'] = '8f00000000000000-LAX';
  return new Request('https://x.test/', { headers });
}

function withCf(request: Request, country: unknown): Request {
  (request as unknown as { cf: unknown }).cf = { country };
  return request;
}

describe('requestCountry', () => {
  it('reads and upper-cases cf.country', () => {
    expect(requestCountry(withCf(req(undefined, false), 'de'))).toBe('DE');
  });

  it('falls back to the cf-ipcountry header when cf-ray is present', () => {
    expect(requestCountry(req('US'))).toBe('US');
  });

  it('ignores the cf-ipcountry header without cf-ray', () => {
    expect(requestCountry(req('US', false))).toBeNull();
  });

  it('prefers cf.country over the header', () => {
    expect(requestCountry(withCf(req('US'), 'FR'))).toBe('FR');
  });

  it('returns null for unknown, Tor, empty or malformed values', () => {
    expect(requestCountry(req('XX'))).toBeNull();
    expect(requestCountry(req('T1'))).toBeNull();
    expect(requestCountry(req(''))).toBeNull();
    expect(requestCountry(req('USA'))).toBeNull();
    expect(requestCountry(req())).toBeNull();
    expect(requestCountry(withCf(req(), 'XX'))).toBeNull();
  });
});
