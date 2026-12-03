import { describe, it, expect } from 'vitest';
import { generateTotpSecret, otpauthUrl, verifyTotp, totpCode } from './totp';

const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

describe('verifyTotp', () => {
  it('accepts the RFC 6238 SHA-1 vectors truncated to 6 digits', () => {
    expect(verifyTotp(RFC_SECRET, '287082', 59_000)).toBe(true);
    expect(verifyTotp(RFC_SECRET, '081804', 1_111_111_109_000)).toBe(true);
  });

  it('accepts the previous step and rejects two steps back', () => {
    const now = 1_111_111_109_000;
    expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, now - 30_000), now)).toBe(true);
    expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, now - 60_000), now)).toBe(false);
  });

  it('rejects malformed codes and tolerates spaces', () => {
    expect(verifyTotp(RFC_SECRET, '28708', 59_000)).toBe(false);
    expect(verifyTotp(RFC_SECRET, 'abcdef', 59_000)).toBe(false);
    expect(verifyTotp(RFC_SECRET, '287 082', 59_000)).toBe(true);
  });
});

describe('generateTotpSecret', () => {
  it('returns 32 base32 characters (20 bytes) and differs each call', () => {
    const a = generateTotpSecret();
    expect(a).toMatch(/^[A-Z2-7]{32}$/);
    expect(generateTotpSecret()).not.toBe(a);
  });
});

describe('otpauthUrl', () => {
  it('encodes issuer and account', () => {
    expect(otpauthUrl('ABC', 'a@b.com', 'My Shop')).toBe(
      'otpauth://totp/My%20Shop:a%40b.com?secret=ABC&issuer=My%20Shop&algorithm=SHA1&digits=6&period=30',
    );
  });
});
