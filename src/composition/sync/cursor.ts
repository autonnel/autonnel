export type SyncStream = 'orders' | 'ad-spend' | 'ad-objects';

export class InvalidSyncCursorError extends Error {
  constructor() {
    super('Invalid cursor');
    this.name = 'InvalidSyncCursorError';
  }
}

const VERSION = 1;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const LEVELS = new Set(['campaign', 'adset', 'ad']);

// Key parts after the leading ordering timestamp; see each reader for the full tuple.
const KEY_SHAPE: Record<SyncStream, Array<(v: string) => boolean>> = {
  orders: [(v) => v.length > 0],
  'ad-spend': [() => true, () => true, () => true, (v) => DAY.test(v)],
  'ad-objects': [(v) => v.length > 0, () => true, (v) => LEVELS.has(v)],
};

function toBase64Url(text: string): string {
  let binary = '';
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(raw: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(raw)) throw new InvalidSyncCursorError();
  const binary = atob(raw.replace(/-/g, '+').replace(/_/g, '/'));
  return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
}

export function encodeCursor(stream: SyncStream, key: string[]): string {
  return toBase64Url(JSON.stringify({ v: VERSION, s: stream, k: key }));
}

export function decodeCursor(stream: SyncStream, raw: string): string[] {
  let body: unknown;
  try {
    body = JSON.parse(fromBase64Url(raw));
  } catch {
    throw new InvalidSyncCursorError();
  }
  const { v, s, k } = (body ?? {}) as { v?: unknown; s?: unknown; k?: unknown };
  if (v !== VERSION || s !== stream || !Array.isArray(k)) throw new InvalidSyncCursorError();
  const shape = KEY_SHAPE[stream];
  if (k.length !== shape.length + 1 || !k.every((part) => typeof part === 'string')) throw new InvalidSyncCursorError();
  const [at, ...rest] = k as string[];
  if (!ISO_TIME.test(at) || Number.isNaN(Date.parse(at))) throw new InvalidSyncCursorError();
  if (!rest.every((part, i) => shape[i](part))) throw new InvalidSyncCursorError();
  return k as string[];
}
