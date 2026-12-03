export const MIN_INTERVAL_MS = 5 * 60 * 1000;
const SEARCH_LIMIT_MS = 31 * 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const CHECKED_OCCURRENCES = 10;

export interface CronFields {
  minute: Set<number>;
  hour: Set<number>;
  dayOfMonth: Set<number>;
  month: Set<number>;
  dayOfWeek: Set<number>;
  dayOfMonthRestricted: boolean;
  dayOfWeekRestricted: boolean;
}

const RANGES: Array<[string, number, number]> = [
  ['minute', 0, 59],
  ['hour', 0, 23],
  ['day of month', 1, 31],
  ['month', 1, 12],
  ['day of week', 0, 7],
];

function parseNumber(text: string, name: string, min: number, max: number): number {
  if (!/^\d+$/.test(text)) throw new Error(`Invalid ${name} value "${text}".`);
  const n = Number(text);
  if (n < min || n > max) throw new Error(`The ${name} value ${n} is outside ${min}-${max}.`);
  return n;
}

function parseField(field: string, name: string, min: number, max: number): Set<number> {
  const out = new Set<number>();
  for (const part of field.split(',')) {
    const [range, stepText, extra] = part.split('/');
    if (extra !== undefined || range === '') throw new Error(`Invalid ${name} field "${field}".`);
    const step = stepText === undefined ? 1 : parseNumber(stepText, `${name} step`, 1, max);
    let lo: number;
    let hi: number;
    if (range === '*') {
      lo = min;
      hi = max;
    } else if (range.includes('-')) {
      const [a, b, more] = range.split('-');
      if (more !== undefined) throw new Error(`Invalid ${name} range "${range}".`);
      lo = parseNumber(a, name, min, max);
      hi = parseNumber(b, name, min, max);
      if (lo > hi) throw new Error(`Invalid ${name} range "${range}".`);
    } else {
      lo = parseNumber(range, name, min, max);
      hi = stepText === undefined ? lo : max;
    }
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return out;
}

export function parseCron(expr: string): CronFields {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) throw new Error('A cron expression needs exactly 5 fields: minute hour day month weekday.');
  const [minute, hour, dayOfMonth, month, dayOfWeek] = fields.map((f, i) => {
    const [name, min, max] = RANGES[i];
    return parseField(f, name, min, max);
  });
  if (dayOfWeek.delete(7)) dayOfWeek.add(0);
  return {
    minute,
    hour,
    dayOfMonth,
    month,
    dayOfWeek,
    dayOfMonthRestricted: !fields[2].startsWith('*'),
    dayOfWeekRestricted: !fields[4].startsWith('*'),
  };
}

export interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number;
}

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timezone: string): Intl.DateTimeFormat {
  let f = formatters.get(timezone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      weekday: 'short',
    });
    formatters.set(timezone, f);
  }
  return f;
}

export function localParts(date: Date, timezone: string): LocalParts {
  const parts: Record<string, string> = {};
  for (const p of formatter(timezone).formatToParts(date)) parts[p.type] = p.value;
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    weekday: WEEKDAYS[parts.weekday],
  };
}

export function isValidTimezone(timezone: string): boolean {
  try {
    formatter(timezone);
    return true;
  } catch {
    return false;
  }
}

function dayMatches(f: CronFields, p: LocalParts): boolean {
  if (!f.month.has(p.month)) return false;
  const dom = f.dayOfMonth.has(p.day);
  const dow = f.dayOfWeek.has(p.weekday);
  if (f.dayOfMonthRestricted && f.dayOfWeekRestricted) return dom || dow;
  return dom && dow;
}

const wallMs = (p: LocalParts) => Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);

interface Cursor {
  t: number;
  p: LocalParts;
}

function shiftLocal(c: Cursor, minutes: number, timezone: string): Cursor {
  const wall = wallMs(c.p) + minutes * MINUTE_MS;
  const guess = wall - (wallMs(c.p) - c.t);
  const atGuess = localParts(new Date(guess), timezone);
  if (wallMs(atGuess) === wall) return { t: guess, p: atGuess };
  const corrected = wall - (wallMs(atGuess) - guess);
  const atCorrected = localParts(new Date(corrected), timezone);
  if (corrected > c.t && wallMs(atCorrected) === wall) return { t: corrected, p: atCorrected };
  return guess >= corrected ? { t: guess, p: atGuess } : { t: corrected, p: atCorrected };
}

function nextRunFields(fields: CronFields, timezone: string, after: Date): Date | null {
  const limit = after.getTime() + SEARCH_LIMIT_MS;
  const start = Math.floor(after.getTime() / MINUTE_MS) * MINUTE_MS + MINUTE_MS;
  let c: Cursor = { t: start, p: localParts(new Date(start), timezone) };
  const previousWall = wallMs(localParts(after, timezone));
  while (c.t <= limit) {
    const p = c.p;
    if (!dayMatches(fields, p)) {
      c = shiftLocal(c, 24 * 60 - (p.hour * 60 + p.minute), timezone);
      continue;
    }
    if (!fields.hour.has(p.hour)) {
      c = shiftLocal(c, 60 - p.minute, timezone);
      continue;
    }
    const from = wallMs(p) === previousWall ? p.minute + 1 : p.minute;
    let target = -1;
    for (let m = from; m < 60; m++) {
      if (fields.minute.has(m)) {
        target = m;
        break;
      }
    }
    if (target === p.minute) return new Date(c.t);
    c = shiftLocal(c, (target === -1 ? 60 : target) - p.minute, timezone);
  }
  return null;
}

const CRON_CACHE_MAX = 200;
const cronCache = new Map<string, CronFields>();

function cachedCron(expr: string): CronFields {
  let fields = cronCache.get(expr);
  if (!fields) {
    fields = parseCron(expr);
    if (cronCache.size >= CRON_CACHE_MAX) cronCache.delete(cronCache.keys().next().value!);
    cronCache.set(expr, fields);
  }
  return fields;
}

export function nextRun(expr: string, timezone: string, after: Date): Date | null {
  return nextRunFields(cachedCron(expr), timezone, after);
}

function intervalText(ms: number): string {
  const minutes = Math.round(ms / MINUTE_MS);
  if (minutes % 60 !== 0) return `${minutes} minutes`;
  const hours = minutes / 60;
  return hours === 1 ? '1 hour' : `${hours} hours`;
}

export function checkSchedule(expr: string, timezone: string, now: Date = new Date(), minIntervalMs: number = MIN_INTERVAL_MS): string | null {
  if (!isValidTimezone(timezone)) return `Unknown timezone "${timezone}". Use an IANA name such as Asia/Shanghai.`;
  let fields: CronFields;
  try {
    fields = cachedCron(expr);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  const runs: Date[] = [];
  let at = now;
  while (runs.length < CHECKED_OCCURRENCES) {
    const next = nextRunFields(fields, timezone, at);
    if (!next) break;
    runs.push(next);
    at = next;
  }
  if (runs.length === 0) return 'The schedule has no run within the next 31 days.';
  for (let i = 1; i < runs.length; i++) {
    if (runs[i].getTime() - runs[i - 1].getTime() < minIntervalMs) {
      return `Runs must be at least ${intervalText(minIntervalMs)} apart.`;
    }
  }
  return null;
}
