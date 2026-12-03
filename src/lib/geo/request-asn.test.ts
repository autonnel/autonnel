import { describe, it, expect } from 'vitest';
import { requestAsn } from './request-asn';

function withCf(cf: unknown): Request {
  const request = new Request('https://x.test/', { headers: { 'cf-ray': '8f00000000000000-LAX' } });
  if (cf !== undefined) (request as unknown as { cf: unknown }).cf = cf;
  return request;
}

describe('requestAsn', () => {
  it('reads cf.asn', () => {
    expect(requestAsn(withCf({ asn: 32934 }))).toBe(32934);
  });

  it('returns null off Workers or for malformed values', () => {
    expect(requestAsn(withCf(undefined))).toBeNull();
    expect(requestAsn(withCf({}))).toBeNull();
    expect(requestAsn(withCf({ asn: '32934' }))).toBeNull();
    expect(requestAsn(withCf({ asn: 0 }))).toBeNull();
    expect(requestAsn(withCf({ asn: 1.5 }))).toBeNull();
  });
});
