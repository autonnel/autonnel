// Rows whose ordering timestamp is newer than this are held back, so a write that commits late
// (its timestamp was taken before a row that is already visible) is never skipped by a cursor.
export const SYNC_SETTLE_MS = 60_000;
export const SYNC_MAX_LIMIT = 500;
export const SYNC_DEFAULT_LIMIT = 100;

export interface SyncPageArgs {
  cursor?: string;
  limit: number;
  now?: Date;
}

export interface SyncPage<T> {
  items: T[];
  nextCursor: string | null;
}

export function watermark(now: Date = new Date()): Date {
  return new Date(now.getTime() - SYNC_SETTLE_MS);
}

export function clampLimit(limit: number): number {
  return Math.max(1, Math.min(SYNC_MAX_LIMIT, Math.floor(limit) || 1));
}

// node-pg returns `timestamp without time zone` as a Date already; strings are UTC by construction.
export function utcDate(value: unknown): Date {
  if (value instanceof Date) return value;
  const s = String(value);
  return new Date(/[zZ]|[+-]\d{2}:?\d{2}$/.test(s) ? s : `${s.replace(' ', 'T')}Z`);
}
