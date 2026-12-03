export const PROBE_HEADER = 'x-autonnel-probe';
export const PROBE_MAX_SKEW_S = 300;

export type ProbeSide = 'visitor' | 'blocked';

const HEADER_PATTERN = /^(\d{1,12})\.(visitor|blocked)\.([0-9a-f]{64})$/;
const encoder = new TextEncoder();

function normalizeHost(host: string): string {
  return host.trim().toLowerCase().replace(/:\d+$/, '');
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(message)));
  return Array.from(sig, (b) => b.toString(16).padStart(2, '0')).join('');
}

function payload(ts: number, host: string, path: string, side: ProbeSide): string {
  return `${ts}\n${normalizeHost(host)}\n${path}\n${side}`;
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function signProbe(input: { secret: string; host: string; path: string; side: ProbeSide; now?: Date }): Promise<string> {
  const ts = Math.floor((input.now ?? new Date()).getTime() / 1000);
  return `${ts}.${input.side}.${await hmacHex(input.secret, payload(ts, input.host, input.path, input.side))}`;
}

export async function verifyProbe(input: {
  header: string | null;
  secret: string | null;
  host: string;
  path: string;
  now?: Date;
}): Promise<{ side: ProbeSide } | null> {
  if (!input.header || !input.secret) return null;
  const match = HEADER_PATTERN.exec(input.header.trim());
  if (!match) return null;
  const ts = Number(match[1]);
  const side = match[2] as ProbeSide;
  const nowS = Math.floor((input.now ?? new Date()).getTime() / 1000);
  if (Math.abs(nowS - ts) > PROBE_MAX_SKEW_S) return null;
  const expected = await hmacHex(input.secret, payload(ts, input.host, input.path, side));
  return constantTimeEqual(expected, match[3]) ? { side } : null;
}
