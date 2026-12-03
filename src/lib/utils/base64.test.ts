import { describe, it, expect } from 'vitest';
import { base64ToBytes, bytesToBase64 } from './base64';

describe('base64', () => {
  it('round-trips every byte value', () => {
    const all = Uint8Array.from({ length: 256 }, (_, i) => i);
    expect(Array.from(base64ToBytes(bytesToBase64(all)))).toEqual(Array.from(all));
  });

  it('rejects invalid input', () => {
    expect(() => base64ToBytes('not base64!')).toThrow('Invalid base64');
  });
});
