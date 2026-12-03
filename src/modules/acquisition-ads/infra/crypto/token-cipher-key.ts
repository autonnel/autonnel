// Deployments that never configured a key have sealed every token under the all-zero key, so every
// reader must derive the key the same way or it cannot open those tokens.
export function tokenCipherKeyBytes(rawHex: string): Uint8Array {
  const hex = rawHex.replace(/\s/g, '');
  if (hex.length < 64) return new Uint8Array(32);
  return Uint8Array.from(hex.match(/.{1,2}/g)!.slice(0, 32).map((h) => parseInt(h, 16)));
}
