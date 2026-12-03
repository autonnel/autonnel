import { localParts } from './schedule';

const MACRO = /^\$today([+-]\d{1,3})?$/;

function shiftedDate(now: Date, timezone: string, days: number): string {
  const { year, month, day } = localParts(now, timezone);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

function resolve(value: unknown, now: Date, timezone: string): unknown {
  if (typeof value === 'string') {
    const m = MACRO.exec(value);
    return m ? shiftedDate(now, timezone, m[1] ? Number(m[1]) : 0) : value;
  }
  if (Array.isArray(value)) return value.map((v) => resolve(v, now, timezone));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolve(v, now, timezone)]));
  }
  return value;
}

export function resolveDateMacros(
  args: Record<string, unknown>,
  now: Date,
  timezone: string,
): Record<string, unknown> {
  return resolve(args, now, timezone) as Record<string, unknown>;
}

export function usesDateMacro(value: unknown): boolean {
  if (typeof value === 'string') return MACRO.test(value);
  if (Array.isArray(value)) return value.some(usesDateMacro);
  if (value !== null && typeof value === 'object') return Object.values(value).some(usesDateMacro);
  return false;
}

export function usesTodayMacro(value: unknown): boolean {
  if (typeof value === 'string') {
    const m = MACRO.exec(value);
    return !!m && (!m[1] || Number(m[1]) === 0);
  }
  if (Array.isArray(value)) return value.some(usesTodayMacro);
  if (value !== null && typeof value === 'object') return Object.values(value).some(usesTodayMacro);
  return false;
}
