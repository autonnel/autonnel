import { describe, it, expect } from 'vitest';
import { tokenCipherKeyBytes } from '@/modules/acquisition-ads/infra/crypto/token-cipher-key';

describe('tokenCipherKeyBytes', () => {
  it('falls back to the all-zero key when the key is missing or short, like the runtime', () => {
    expect(tokenCipherKeyBytes('')).toEqual(new Uint8Array(32));
    expect(tokenCipherKeyBytes('abcd')).toEqual(new Uint8Array(32));
  });

  it('parses a 64 hex char key into 32 bytes, ignoring whitespace', () => {
    const bytes = tokenCipherKeyBytes(` ${'ab'.repeat(32)} `);
    expect(bytes).toHaveLength(32);
    expect(bytes[0]).toBe(0xab);
  });
});
